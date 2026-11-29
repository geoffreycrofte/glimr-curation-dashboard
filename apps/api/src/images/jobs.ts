/**
 * An image generated for a composition: the post's text, the topic's image settings and
 * its reference image go to the image model; the image joins the composition's images like
 * an uploaded one (at the end), and its text alternative is proposed right after.
 */
import {
  errorCode,
  geminiImageCostUsd,
  IMAGE_MODEL,
  isReferencePath,
  type DraftChannel,
  type Lang,
} from '@glimr/shared'
import type { UsageEntry } from '../collect/types'
import type { CompositionRow } from '../compose/jobs'
import { imageSize, type ImageGenerator, type ImageUsage } from './gemini'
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
  key(workspaceId: string, provider: 'google'): Promise<string | undefined>
  missingKeyError?(workspaceId: string, provider: string): Promise<string>
  logUsage(composition: CompositionRow, entry: UsageEntry): Promise<void>
}

export interface ImageDeps {
  store: ImageStore
  generate: ImageGenerator
  /** Proposes the text alternative of the new image (the describe-media job). */
  describe(mediaId: string): Promise<unknown>
  newId(): string
}

function usageEntry(usage: ImageUsage): UsageEntry {
  return {
    provider: 'google',
    model: IMAGE_MODEL,
    operation: 'image_generation',
    units: { ...usage, prompt_version: IMAGE_PROMPT_VERSION },
    cost_usd: geminiImageCostUsd(IMAGE_MODEL, usage),
  }
}

/** The text the image goes with: the first post written, else the subject and the notes. */
export function postText(
  composition: Pick<CompositionRow, 'subject' | 'notes'>,
  posts: { lang: Lang; body: string }[],
  langs: readonly Lang[],
): string {
  for (const lang of langs) {
    const post = posts.find((p) => p.lang === lang && p.body.trim())
    if (post) return post.body
  }
  return [composition.subject, composition.notes].filter((s) => s.trim()).join('\n\n')
}

export async function runGenerateImage(deps: ImageDeps, compositionId: string) {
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
  const apiKey = await store.key(composition.workspace_id, 'google')
  if (!apiKey)
    return fail(
      (await store.missingKeyError?.(composition.workspace_id, 'google')) ??
        errorCode('missing_credential', 'google'),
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

  const result = await deps.generate({
    apiKey,
    model: IMAGE_MODEL,
    aspect: settings.aspect,
    prompt: imagePrompt({ post: text, style: settings.style_prompt, hasReference: !!reference }),
    reference,
  })
  if (result.usage) await store.logUsage(composition, usageEntry(result.usage))
  if (!result.ok) return fail(result.error)
  if (result.bytes.length > MAX_IMAGE_BYTES) return fail('image_too_large')
  const size = imageSize(result.bytes)
  if (!size) return fail(errorCode('provider_response', 'google'))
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
