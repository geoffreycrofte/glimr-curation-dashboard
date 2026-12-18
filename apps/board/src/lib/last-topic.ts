/** The last topic opened, for the app's shortcuts (manifest): they open in it. */
const STORAGE_KEY = 'glimr.lastTopic'

export function rememberTopic(topicId: string) {
  try {
    localStorage.setItem(STORAGE_KEY, topicId)
  } catch {
    // storage unavailable: the shortcuts take the first topic
  }
}

export function lastTopic(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEY)
  } catch {
    return null
  }
}
