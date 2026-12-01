/**
 * The image prompt: only how the tool works (ground the image in the post, the reference
 * image, a technical limit of the models). The look of the images is the person's own
 * setting (ai.image.style_prompt), passed as such.
 */
export const IMAGE_PROMPT_VERSION = 'image-v2'

export function imagePrompt(input: { post: string; style: string; hasReference: boolean }): string {
  const lines = [
    'Create one image to go with the social media post below (its subject and its opening).',
    'Ground it in the post: show its subject. Do not add facts, brands, logos or real people the post does not name.',
    'Generated text in images is often misspelled: avoid lettering unless the image settings ask for it, and then keep it to a few words.',
  ]
  if (input.hasReference)
    lines.push(
      'The attached image is the reference of this topic: draw from it as the image settings say (style, colours, characters, brand elements). Do not copy it as is.',
    )
  lines.push(
    '',
    '<image_settings>',
    input.style.trim() || '(none: choose a clean, professional look that suits the post)',
    '</image_settings>',
    '',
    '<post>',
    input.post.trim(),
    '</post>',
  )
  return lines.join('\n')
}
