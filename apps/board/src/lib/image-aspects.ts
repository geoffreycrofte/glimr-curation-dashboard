import type { ImageAspect } from '@glimr/shared'

/** Translation key of each image shape (imageSettings.aspects.*). */
export const ASPECT_KEYS: Record<ImageAspect, string> = {
  '1:1': 'square',
  '4:5': 'portrait',
  '9:16': 'vertical',
  '16:9': 'landscape',
  '3:2': 'photo',
}
