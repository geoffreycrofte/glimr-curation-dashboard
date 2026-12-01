import { parseTopicConfig, postTail } from '@glimr/shared'
import { describe, expect, it, vi } from 'vitest'
import type { UsageEntry } from '../collect/types'
import type { CompositionRow } from '../compose/jobs'
import { imageSize, readImage, readUsage, type ImageGenerator } from './gemini'
import { MAX_IMAGE_BYTES, postText, runGenerateImage, type ImageStore, type NewMedia } from './jobs'
import { imagePrompt } from './prompt'

/** A 1376 x 768 JPEG header: SOI, APP0, SOF0. */
const jpeg = new Uint8Array([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x03, 0x00, 0x05,
  0x60, 0x03,
])

const config = parseTopicConfig({
  output_langs: ['fr', 'en'],
  image: {
    style_prompt: 'Aquarelle, tons chauds.',
    reference_path: '0b1e2c3d-4f5a-4b6c-8d7e-9f0a1b2c3d4e/reference/logo.png',
  },
})

function composition(): CompositionRow {
  return {
    id: 'c1',
    topic_id: '0b1e2c3d-4f5a-4b6c-8d7e-9f0a1b2c3d4e',
    workspace_id: 'w1',
    subject: 'Version 2',
    mode: 'notes',
    notes: '',
    link: '',
    sources: [],
    channels: [],
    draft_status: 'idle',
    research_status: 'idle',
    topic: { name_en: 'Topic', config, monthly_budget_usd: 10 },
  }
}

function fakeStore() {
  const state = {
    status: 'pending' as string,
    fields: {} as Record<string, unknown>,
    usage: [] as UsageEntry[],
    uploaded: [] as string[],
    removed: [] as string[],
    inserted: [] as NewMedia[],
    spent: 0,
    key: 'g-key' as string | undefined,
    insertFails: false,
  }
  const store: ImageStore = {
    composition: async () => composition(),
    updateComposition: async (_id, fields) => {
      Object.assign(state.fields, fields)
      if (typeof fields.image_status === 'string') state.status = fields.image_status
    },
    imageStatus: async () => state.status,
    postBodies: async () => [{ channel: 'linkedin', lang: 'fr', body: 'La version 2 est sortie.' }],
    mediaBytes: async () => new Uint8Array([9]),
    uploadMedia: async (path) => void state.uploaded.push(path),
    removeFile: async (path) => void state.removed.push(path),
    insertMedia: async (media) => {
      if (state.insertFails) throw new Error('Too many images')
      state.inserted.push(media)
      return 'm1'
    },
    monthCostUsd: async () => state.spent,
    key: async () => state.key,
    logUsage: async (_c, entry) => void state.usage.push(entry),
  }
  return { state, store }
}

const billing = {
  provider: 'google',
  model: 'gemini-nano-banana-2.1',
  units: { input_tokens: 600, image_output_tokens: 1120, other_output_tokens: 0 },
  cost_usd: 0.0345,
}

function deps(store: ImageStore, generate: ImageGenerator) {
  const describe = vi.fn(async () => 'described')
  const unused: ImageGenerator = async () => ({ ok: false, error: 'unexpected' })
  return {
    describe,
    deps: {
      store,
      generators: { gemini: generate, flux: unused, openai: unused },
      describe,
      newId: () => 'img',
    },
  }
}

describe('generate an image', () => {
  it('stores the image, logs its cost and proposes its text alternative', async () => {
    const { state, store } = fakeStore()
    const generate = vi.fn<ImageGenerator>(async () => ({
      ok: true,
      bytes: jpeg,
      mime: 'image/jpeg',
      billing,
    }))
    const { deps: d, describe } = deps(store, generate)
    expect(await runGenerateImage(d, 'c1')).toBe('generated')
    const call = generate.mock.calls[0]![0]
    expect(call.prompt).toContain('Aquarelle, tons chauds.')
    expect(call.prompt).toContain('Version 2\n\nLa version 2 est sortie.')
    expect(call.reference?.mime).toBe('image/png')
    expect(state.uploaded).toEqual(['0b1e2c3d-4f5a-4b6c-8d7e-9f0a1b2c3d4e/c1/img.jpg'])
    expect(state.inserted[0]).toMatchObject({ width: 1376, height: 768, origin: 'generated' })
    expect(state.usage[0]).toMatchObject({ provider: 'google', operation: 'image_generation' })
    expect(state.usage[0]!.cost_usd).toBe(0.0345)
    expect(state.status).toBe('idle')
    expect(describe).toHaveBeenCalledWith('m1')
  })

  it('says why when the model declines, and still logs what it cost', async () => {
    const { state, store } = fakeStore()
    const { deps: d } = deps(store, async () => ({ ok: false, error: 'image_blocked', billing }))
    expect(await runGenerateImage(d, 'c1')).toBe('image_blocked')
    expect(state.fields.image_error).toBe('image_blocked')
    expect(state.usage).toHaveLength(1)
  })

  it('refuses an image over what the networks take', async () => {
    const { state, store } = fakeStore()
    const big = new Uint8Array(MAX_IMAGE_BYTES + 1)
    big.set(jpeg)
    const { deps: d } = deps(store, async () => ({
      ok: true,
      bytes: big,
      mime: 'image/jpeg',
      billing,
    }))
    expect(await runGenerateImage(d, 'c1')).toBe('image_too_large')
    expect(state.uploaded).toEqual([])
  })

  it('stops before calling the model without a key or over the budget', async () => {
    const generate = vi.fn<ImageGenerator>()
    const noKey = fakeStore()
    noKey.state.key = undefined
    expect(await runGenerateImage(deps(noKey.store, generate).deps, 'c1')).toBe(
      'missing_credential:google',
    )
    const spent = fakeStore()
    spent.state.spent = 10
    expect(await runGenerateImage(deps(spent.store, generate).deps, 'c1')).toBe('budget_exceeded')
    expect(generate).not.toHaveBeenCalled()
  })

  it('removes the file when the composition filled up meanwhile', async () => {
    const { state, store } = fakeStore()
    state.insertFails = true
    const { deps: d } = deps(store, async () => ({
      ok: true,
      bytes: jpeg,
      mime: 'image/jpeg',
      billing,
    }))
    expect(await runGenerateImage(d, 'c1')).toBe('too_many_images')
    expect(state.removed).toEqual(['0b1e2c3d-4f5a-4b6c-8d7e-9f0a1b2c3d4e/c1/img.jpg'])
  })

  it("uses the topic's model, with the workspace's own key only", async () => {
    const { state, store } = fakeStore()
    const keys: string[] = []
    store.key = async (_w, provider) => {
      keys.push(provider)
      return undefined
    }
    store.missingKeyError = async () => 'token_quota_reached'
    const flux = parseTopicConfig({ ...config, image: { ...config.image, provider: 'flux' } })
    store.composition = async () => ({
      ...composition(),
      topic: { ...composition().topic, config: flux },
    })
    const generate = vi.fn<ImageGenerator>()
    // No BFL key: said as such, never Glimr's quota (Glimr provides Gemini only).
    expect(await runGenerateImage(deps(store, generate).deps, 'c1')).toBe('missing_credential:bfl')
    expect(keys).toEqual(['bfl'])
    expect(state.fields.image_error).toBe('missing_credential:bfl')
  })

  it('gives the base style then the own words, and the shape chosen for this image', async () => {
    const { store } = fakeStore()
    const styled = parseTopicConfig({
      ...config,
      image: { ...config.image, style_preset: 'flat', aspect: '1:1' },
    })
    store.composition = async () => ({
      ...composition(),
      topic: { ...composition().topic, config: styled },
    })
    const generate = vi.fn<ImageGenerator>(async () => ({
      ok: true,
      bytes: jpeg,
      mime: 'image/jpeg',
      billing,
    }))
    await runGenerateImage(deps(store, generate).deps, 'c1', '9:16')
    const call = generate.mock.calls[0]![0]
    expect(call.aspect).toBe('9:16')
    expect(call.prompt).toContain('Flat vector illustration')
    expect(call.prompt.indexOf('Flat vector')).toBeLessThan(call.prompt.indexOf('Aquarelle'))
  })

  it('does nothing when no generation was asked', async () => {
    const { state, store } = fakeStore()
    state.status = 'idle'
    const generate = vi.fn<ImageGenerator>()
    expect(await runGenerateImage(deps(store, generate).deps, 'c1')).toBe('skipped')
    expect(generate).not.toHaveBeenCalled()
  })
})

describe('reference image', () => {
  it("is read only from the topic's own folder", async () => {
    const { isReferencePath } = await import('@glimr/shared')
    expect(
      isReferencePath(
        '0b1e2c3d-4f5a-4b6c-8d7e-9f0a1b2c3d4e',
        '0b1e2c3d-4f5a-4b6c-8d7e-9f0a1b2c3d4e/reference/logo.png',
      ),
    ).toBe(true)
    expect(
      isReferencePath(
        '0b1e2c3d-4f5a-4b6c-8d7e-9f0a1b2c3d4e',
        'aaaaaaaa-0000-4000-8000-000000000000/reference/x.png',
      ),
    ).toBe(false)
    expect(
      isReferencePath(
        '0b1e2c3d-4f5a-4b6c-8d7e-9f0a1b2c3d4e',
        '0b1e2c3d-4f5a-4b6c-8d7e-9f0a1b2c3d4e/reference/../../x.png',
      ),
    ).toBe(false)
  })
})

describe('image prompt', () => {
  it('carries the settings of the person, and no style of its own when there are none', () => {
    const prompt = imagePrompt({ post: 'Texte', style: '', hasReference: false })
    expect(prompt).toContain('<post>\nTexte\n</post>')
    expect(prompt).not.toContain('attached image')
    expect(imagePrompt({ post: 'Texte', style: 'Noir et blanc', hasReference: true })).toContain(
      'Noir et blanc',
    )
  })

  it('keeps the subject and the first paragraph of the post, not the whole post', () => {
    const post = {
      lang: 'fr' as const,
      body: 'Idée centrale, en une phrase.\n\nDétails.\n\nAppel à l’action.',
    }
    expect(postText({ subject: 'Sujet', notes: '' }, [post], ['fr'])).toBe(
      'Sujet\n\nIdée centrale, en une phrase.',
    )
  })

  it('goes with the first post written, in the order of the languages', () => {
    const posts = [
      { lang: 'en' as const, body: 'English' },
      { lang: 'fr' as const, body: 'Français' },
    ]
    expect(postText({ subject: 'S', notes: '' }, posts, ['fr', 'en'])).toBe('S\n\nFrançais')
    expect(postText({ subject: 'S', notes: 'N' }, [], ['fr'])).toBe('S\n\nN')
  })
})

describe('Gemini answers', () => {
  it('reads the last image and the tokens by modality', () => {
    const body = {
      steps: [
        { type: 'model_output', content: [{ type: 'text', text: 'Voici' }] },
        {
          type: 'model_output',
          content: [{ type: 'image', data: 'AAA=', mime_type: 'image/jpeg' }],
        },
      ],
      usage: {
        total_input_tokens: 600,
        total_output_tokens: 1130,
        total_thought_tokens: 40,
        output_tokens_by_modality: [
          { modality: 'image', tokens: 1120 },
          { modality: 'text', tokens: 10 },
        ],
      },
    }
    expect(readImage(body)).toMatchObject({ data: 'AAA=', mime_type: 'image/jpeg' })
    expect(readUsage(body)).toEqual({
      input_tokens: 600,
      image_output_tokens: 1120,
      other_output_tokens: 50,
    })
    expect(readImage({ steps: [] })).toBeNull()
  })

  it('reads the size of a JPEG or a PNG', () => {
    expect(imageSize(jpeg)).toEqual({ width: 1376, height: 768 })
    const png = new Uint8Array(32)
    png.set([0x89, 0x50, 0x4e, 0x47])
    new DataView(png.buffer).setUint32(16, 1024)
    new DataView(png.buffer).setUint32(20, 1280)
    expect(imageSize(png)).toEqual({ width: 1024, height: 1280 })
    expect(imageSize(new Uint8Array([1, 2, 3]))).toBeNull()
  })
})

describe('mention of a generated image', () => {
  const withLabel = parseTopicConfig({
    image: { ai_label: { fr: 'Image générée par IA.' } },
    linkedin: { signature: { fr: 'Signature' } },
  })
  it('follows the post when it carries a generated image, before the signature', () => {
    expect(postTail(withLabel, 'linkedin', 'fr', true)).toBe('Image générée par IA.\n\nSignature')
    expect(postTail(withLabel, 'bluesky', 'fr', true)).toBe('Image générée par IA.')
  })
  it('stays out otherwise', () => {
    expect(postTail(withLabel, 'linkedin', 'fr', false)).toBe('Signature')
    expect(postTail(withLabel, 'bluesky', 'en', true)).toBe('')
  })
})
