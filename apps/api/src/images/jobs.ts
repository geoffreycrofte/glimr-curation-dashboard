/**
 * An image generated for a composition: the post's text, the topic's image settings and
 * its reference image go to the image model; the image joins the composition's images like
 * an uploaded one (at the end), and its text alternative is proposed right after.
 */
import {
  errorCode,
  IMAGE_MODEL,
  IMAGE_ASPECTS,
  IMAGE_PROVIDER_KEY,
  imageStyleText,
  type ImageAspect,
  PROVIDED_IMAGE_PROVIDERS,
  type ImageProvider,
  isReferencePath,
  type DraftChannel,
  type Lang,
} from '@glimr/shared'
import type { UsageEntry } from '../collect/types'
import type { CompositionRow } from '../compose/jobs'
import { imageSize, type ImageBilling, type ImageGenerator } from './gemini'
import { IMAGE_PROMPT_VERSION, imagePrompt } from './prompt'

/** The most the networks take: Bluesky's 2 MB (app.bsky.embed.images), also our bucket's limit. */
export const MAX_IMAGE_BYTES = 2_000_000

export interface NewMedia {
  composition_id: string
  topic_id: string
  storage_path: string
  mime: string
  bytes: number
  width: number
  height: number
  origin: 'generated'
  alt_status: 'pending'
}

export interface ImageStore {
  composition(id: string): Promise<(CompositionRow & { image_status?: string }) | null>
  updateComposition(id: string, fields: Record<string, unknown>): Promise<void>
  /** The composition's posts, to show the image model what the image goes with. */
  postBodies(compositionId: string): Promise<{ channel: DraftChannel; lang: Lang; body: string }[]>
  imageStatus(compositionId: string): Promise<string | null>
  mediaBytes(path: string): Promise<Uint8Array>
  uploadMedia(path: string, bytes: Uint8Array, mime: string): Promise<void>
  removeFile(path: string): Promise<void>
  /** Inserts the image, after the others; returns its id. */
  insertMedia(media: NewMedia): Promise<string>
  monthCostUsd(topicId: string): Promise<number>
  key(workspaceId: string, provider: 'google' | 'bfl' | 'openai'): Promise<string | undefined>
  missingKeyError?(workspaceId: string, provider: string): Promise<string>
  logUsage(composition: CompositionRow, entry: UsageEntry): Promise<void>
}

export interface ImageDeps {
  store: ImageStore
  /** One generator per image model; the topic chooses (Gemini by default). */
  generators: Record<ImageProvider, ImageGenerator>
  /** Proposes the text alternative of the new image (the describe-media job). */
  describe(mediaId: string): Promise<unknown>
  newId(): string
}

function usageEntry(billing: ImageBilling): UsageEntry {
  return {
    provider: billing.provider,
    model: billing.model,
    operation: 'image_generation',
    units: { ...billing.units, prompt_version: IMAGE_PROMPT_VERSION },
    cost_usd: billing.cost_usd,
  }
}

/** Characters of the post's opening given to the image model. */
export const IMAGE_POST_CHARS = 600

/**
 * What the image shows: the subject and the opening of the first post written (its first
 * paragraph), not the whole post, whose details, figures and call to action would pull the
 * picture away from the central idea. Without a post: the subject and the notes.
 */
export function postText(
  composition: Pick<CompositionRow, 'subject' | 'notes'>,
  posts: { lang: Lang; body: string }[],
  langs: readonly Lang[],
): string {
  const subject = composition.subject.trim()
  for (const lang of langs) {
    const post = posts.find((p) => p.lang === lang && p.body.trim())
    if (!post) continue
    const opening = post.body
      .trim()
      .split(/\n\s*\n/)[0]!
      .trim()
      .slice(0, IMAGE_POST_CHARS)
    return [subject, opening].filter(Boolean).join('\n\n')
  }
  return [subject, composition.notes.trim()].filter(Boolean).join('\n\n')
}

/**
 * `aspect`: the shape chosen for this image in Création; else the topic's own.
 */
export async function runGenerateImage(
  deps: ImageDeps,
  compositionId: string,
  aspect?: ImageAspect,
) {
  const { store } = deps
  if ((await store.imageStatus(compositionId)) !== 'pending') return 'skipped'
  const fail = async (error: string) => {
    await store.updateComposition(compositionId, { image_status: 'failed', image_error: error })
    return error
  }
  const composition = await store.composition(compositionId)
  if (!composition) return fail('unexpected')
  const { config, monthly_budget_usd } = composition.topic
  if ((await store.monthCostUsd(composition.topic_id)) >= monthly_budget_usd)
    return fail('budget_exceeded')
  // Gemini may run on Glimr's key (Essential, Pro); FLUX and OpenAI on the workspace's only.
  const provider = config.image.provider
  const keyName = IMAGE_PROVIDER_KEY[provider]
  const apiKey = await store.key(composition.workspace_id, keyName)
  if (!apiKey)
    return fail(
      (PROVIDED_IMAGE_PROVIDERS.includes(provider)
        ? await store.missingKeyError?.(composition.workspace_id, keyName)
        : undefined) ?? errorCode('missing_credential', keyName),
    )

  const text = postText(composition, await store.postBodies(compositionId), config.output_langs)
  if (!text.trim()) return fail('insufficient_content')

  // The reference image is a help, not a must: a file gone missing does not block.
  const settings = config.image
  let reference: { mime: string; bytes: Uint8Array } | undefined
  if (settings.reference_path && isReferencePath(composition.topic_id, settings.reference_path)) {
    try {
      const bytes = await store.mediaBytes(settings.reference_path)
      const mime = settings.reference_path.endsWith('.png')
        ? 'image/png'
        : settings.reference_path.endsWith('.webp')
          ? 'image/webp'
          : 'image/jpeg'
      reference = { mime, bytes }
    } catch {
      reference = undefined
    }
  }

  const result = await deps.generators[provider]({
    apiKey,
    // FLUX and OpenAI use their own model (flux.ts, openai.ts); Gemini's is set here.
    model: IMAGE_MODEL,
    aspect: aspect && IMAGE_ASPECTS.includes(aspect) ? aspect : settings.aspect,
    prompt: imagePrompt({
      post: text,
      style: imageStyleText(settings.style_preset, settings.style_prompt),
      hasReference: !!reference,
    }),
    reference,
  })
  if (result.billing) await store.logUsage(composition, usageEntry(result.billing))
  if (!result.ok) return fail(result.error)
  if (result.bytes.length > MAX_IMAGE_BYTES) return fail('image_too_large')
  const size = imageSize(result.bytes)
  if (!size) return fail(errorCode('provider_response', keyName))
  const mime = result.mime === 'image/png' ? 'image/png' : 'image/jpeg'

  const path = `${composition.topic_id}/${composition.id}/${deps.newId()}.${mime === 'image/png' ? 'png' : 'jpg'}`
  await store.uploadMedia(path, result.bytes, mime)
  let mediaId: string
  try {
    mediaId = await store.insertMedia({
      composition_id: composition.id,
      topic_id: composition.topic_id,
      storage_path: path,
      mime,
      bytes: result.bytes.length,
      width: size.width,
      height: size.height,
      origin: 'generated',
      alt_status: 'pending',
    })
  } catch {
    // Four images were added meanwhile: the composition is full.
    await store.removeFile(path)
    return fail('too_many_images')
  }
  await store.updateComposition(compositionId, { image_status: 'idle', image_error: null })
  await deps.describe(mediaId)
  return 'generated'
}
