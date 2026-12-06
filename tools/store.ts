/** Reading and writing the library's records on disk, and minting IDs. */
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { Person, Version, Work } from './model.ts'

export const ROOT = join(import.meta.dirname, '..')
export const path = (...p: string[]) => join(ROOT, ...p)

const B32 = '0123456789abcdefghjkmnpqrstvwxyz' // Crockford: no i, l, o, u

export function sha256(buf: Buffer | string): string {
  return createHash('sha256').update(buf).digest('hex')
}

function readDir<T>(dir: string, file: (name: string) => string): T[] {
  if (!existsSync(path(dir))) return []
  return readdirSync(path(dir))
    .filter((n) => !n.startsWith('.'))
    .map((n) => JSON.parse(readFileSync(path(dir, file(n)), 'utf8')) as T)
}

export interface Library {
  people: Map<string, Person>
  works: Map<string, Work>
  versions: Map<string, Version>
}

export function load(): Library {
  return {
    people: new Map(readDir<Person>('people', (n) => n).map((p) => [p.id, p])),
    works: new Map(readDir<Work>('works', (n) => n).map((w) => [w.id, w])),
    versions: new Map(readDir<Version>('versions', (n) => join(n, 'version.json')).map((v) => [v.id, v])),
  }
}

/** A new ID with this prefix that isn't in use. */
export function mint<P extends 'p' | 'w' | 'v'>(prefix: P, lib: Library): `${P}-${string}` {
  const used = new Set([...lib.people.keys(), ...lib.works.keys(), ...lib.versions.keys()])
  for (;;) {
    const id = `${prefix}-${[...randomBytes(6)].map((b) => B32[b & 31]).join('')}` as const
    if (!used.has(id)) return id
  }
}

function writeJson(file: string, value: unknown) {
  mkdirSync(dirname(file), { recursive: true })
  const next = `${JSON.stringify(value, null, 2)}\n`
  if (existsSync(file) && readFileSync(file, 'utf8') === next) return
  writeFileSync(file, next)
}

export function savePerson(p: Person, lib: Library) {
  lib.people.set(p.id, p)
  writeJson(path('people', `${p.id}.json`), p)
}
export function saveWork(w: Work, lib: Library) {
  lib.works.set(w.id, w)
  writeJson(path('works', `${w.id}.json`), w)
}
export function saveVersion(v: Version, lib: Library) {
  lib.versions.set(v.id, v)
  writeJson(path('versions', v.id, 'version.json'), v)
}

/** Write the score beside its version if it changed; returns whether it did. */
export function saveScore(v: Version, data: Buffer): boolean {
  const file = path('versions', v.id, 'score.mxl')
  if (existsSync(file) && sha256(readFileSync(file)) === sha256(data)) return false
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, data)
  return true
}
