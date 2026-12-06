// A loader read that never blocks the page for long. On a slow or failed
// read it gives up and the page loads the data live instead.
export async function withTimeout<T>(
  read: Promise<T> | undefined,
  ms = 4_000,
): Promise<T | undefined> {
  if (!read) return undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      read,
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), ms)
      }),
    ])
  } catch {
    return undefined
  } finally {
    clearTimeout(timer)
  }
}
