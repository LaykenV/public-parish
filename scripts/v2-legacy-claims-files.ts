// All working files stay in a new, owner-only local directory.
import {
  constants,
  closeSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

export const cache = join(homedir(), '.cache', 'public-parish-v2')
export function ensure(value: unknown, reason: string): asserts value {
  if (!value) throw new Error(reason)
}
export function runDirectory(name: string | undefined, create: boolean) {
  ensure(
    name &&
      /^[a-z0-9][a-z0-9-]{0,63}$/.test(name) &&
      realpathSync(cache) === cache,
    'invalid_destination',
  )
  const root = join(cache, 'legacy-claims')
  if (create) mkdirSync(root, { mode: 0o700, recursive: true })
  const directory = join(root, name)
  for (const path of [root, directory]) {
    if (path === directory && create) mkdirSync(directory, { mode: 0o700 })
    const stat = lstatSync(path)
    ensure(
      stat.isDirectory() &&
        stat.uid === process.getuid?.() &&
        (stat.mode & 0o777) === 0o700 &&
        realpathSync(path) === path,
      'insecure_directory',
    )
  }
  return directory
}
export function readLocal(location: string, max: number, ownerOnly = false) {
  const path = resolve(location)
  ensure(realpathSync(path) === path, 'untrusted_path')
  const fd = openSync(
    path,
    constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW,
  )
  try {
    const stat = fstatSync(fd)
    ensure(stat.isFile() && stat.size > 0 && stat.size <= max, 'invalid_file')
    if (ownerOnly)
      ensure(
        stat.uid === process.getuid?.() &&
          (stat.mode & 0o777) === 0o600 &&
          stat.nlink === 1,
        'insecure_file',
      )
    const data = readFileSync(fd)
    ensure(data.length === stat.size, 'file_changed')
    return data
  } finally {
    closeSync(fd)
  }
}
export function save(path: string, data: unknown) {
  writeFileSync(path, JSON.stringify(data) + '\n', { mode: 0o600, flag: 'wx' })
}
