/**
 * Build the published library into dist/:
 *
 *   catalogue.json       every ready work, version and person, compact, for searching on the device
 *   catalogue.meta.json  build number, date and the catalogue's hash (tiny; the app checks it for updates)
 *   files/<sha256>.mxl   the scores, named by their hash, so they can be cached forever
 *   _headers             CORS and caching rules for Cloudflare
 *
 * Only versions that pass tools/check.ts go in. Original PDFs go to R2 (files.segno.band), not here.
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { checkLibrary } from './check.ts'
import { LICENCES } from './licence.ts'
import { INSTRUMENTS } from './model.ts'
import { load, path, sha256 } from './store.ts'

/** The catalogue format; the app refuses a format it doesn't know. */
export const FORMAT = 1

const lib = load()
const { errors, ok } = checkLibrary(lib)
if (errors.length) {
  console.error(`${errors.length} errors; run tools/check.ts`)
  process.exit(1)
}

const dist = path('dist')
rmSync(dist, { recursive: true, force: true })
mkdirSync(path('dist', 'files'), { recursive: true })

const versions = ok
  .map((v) => {
    const last = v.revisions.at(-1)!
    copyFileSync(path('versions', v.id, 'score.mxl'), path('dist', 'files', `${last.sha256}.mxl`))
    const l = LICENCES[v.licence.id]!
    return {
      id: v.id,
      work: v.work,
      kind: v.kind,
      basedOn: v.basedOn,
      credits: v.credits.map((c) => ({ role: c.role, ...(c.person ? { person: c.person } : { name: c.name }) })),
      source: { site: v.source.site, url: v.source.url },
      licence: { id: v.licence.id, name: l.name, url: l.url, shareAlike: l.shareAlike },
      attribution: v.licence.attribution,
      parts: v.parts.map((p) => ({ id: p.id, name: p.name, ...(p.instrument ? { instrument: p.instrument } : {}) })),
      bars: v.bars,
      check: { level: v.check.level, barsAddUp: v.check.barsAddUp },
      file: `files/${last.sha256}.mxl`,
      sha256: last.sha256,
      bytes: last.bytes,
      rev: last.rev,
      revised: last.date,
      revNote: last.note,
      ...(v.original ? { original: v.original } : {}),
    }
  })
  .sort((a, b) => a.id.localeCompare(b.id))

const workIds = new Set(versions.map((v) => v.work))
const works = [...lib.works.values()].filter((w) => workIds.has(w.id)).sort((a, b) => a.id.localeCompare(b.id))
const personIds = new Set(works.flatMap((w) => [...w.composers, ...(w.lyricists ?? [])]))
for (const v of versions) for (const c of v.credits) if ('person' in c && c.person) personIds.add(c.person)
const people = [...lib.people.values()]
  .filter((p) => personIds.has(p.id))
  .map(({ id, name, display, aliases, born, died }) => ({ id, name, display, aliases, born, died }))
  .sort((a, b) => a.id.localeCompare(b.id))

const built = new Date().toISOString()
const catalogue = {
  format: FORMAT,
  built,
  licence: 'CC0-1.0',
  instruments: Object.fromEntries(Object.entries(INSTRUMENTS).map(([id, i]) => [id, i.name])),
  people,
  works,
  versions,
}
const text = JSON.stringify(catalogue)
writeFileSync(path('dist', 'catalogue.json'), text)
const meta = {
  format: FORMAT,
  built,
  sha256: sha256(text),
  bytes: Buffer.byteLength(text),
  works: works.length,
  versions: versions.length,
}
writeFileSync(path('dist', 'catalogue.meta.json'), `${JSON.stringify(meta, null, 2)}\n`)

// Open to any site (it's public data, fetched without credentials). Scores never change under their name; the
// catalogue is checked on every fetch.
writeFileSync(
  path('dist', '_headers'),
  `/*
  Access-Control-Allow-Origin: *
  X-Content-Type-Options: nosniff

/files/*
  Cache-Control: public, max-age=31536000, immutable
  Content-Type: application/vnd.recordare.musicxml

/catalogue.json
  Cache-Control: no-cache

/catalogue.meta.json
  Cache-Control: no-cache
`,
)

const page = path('site', 'index.html')
if (existsSync(page)) {
  writeFileSync(
    path('dist', 'index.html'),
    readFileSync(page, 'utf8').replace('{{works}}', String(works.length)).replace('{{versions}}', String(versions.length)).replace('{{built}}', built.slice(0, 10)),
  )
}

const mb = (n: number) => `${(n / 1e6).toFixed(1)} MB`
const scoreBytes = versions.reduce((s, v) => s + v.bytes, 0)
console.log(`Built ${works.length} works, ${versions.length} versions, ${people.length} people`)
console.log(`catalogue.json ${mb(meta.bytes)}, scores ${mb(scoreBytes)}`)
