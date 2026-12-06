/**
 * Import OpenScore String Quartets (CC0) from its GitHub mirror, pinned to one commit.
 *
 *   node tools/import-openscore.ts [commit]
 *
 * Uses the .mxl files committed in the repo (exported by MuseScore); scores that only exist as MuseScore files are
 * listed and skipped until there's a MuseScore on hand to convert them. Running it again changes nothing unless
 * OpenScore changed a score, which then becomes a new revision of the same version.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { CatalogueNumber, Person, Version, Work } from './model.ts'
import { musicXmlText, scoreFacts } from './musicxml.ts'
import { load, mint, path, saveScore, savePerson, saveVersion, saveWork, sha256, type Library } from './store.ts'

const REPO = 'OpenScore/StringQuartets'
const today = new Date().toISOString().slice(0, 10)

async function get(url: string, cacheAs: string): Promise<Buffer> {
  const file = path('cache', cacheAs)
  if (existsSync(file)) return readFileSync(file)
  const res = await fetch(url)
  if (!res.ok) throw Object.assign(new Error(`${res.status} ${url}`), { status: res.status })
  const buf = Buffer.from(await res.arrayBuffer())
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, buf)
  return buf
}

function tsv(text: string): Record<string, string>[] {
  const [head, ...rows] = text.trim().split('\n').map((l) => l.split('\t'))
  return rows.map((r) => Object.fromEntries(head!.map((h, i) => [h, r[i] ?? ''])))
}

const rawUrl = (commit: string, p: string) =>
  `https://raw.githubusercontent.com/${REPO}/${commit}/${p.split('/').map(encodeURIComponent).join('/')}`

/** "Op.39 No.3", "K.387", "D 810", "Hob.III:77" in a title. */
export function catalogueNumbers(title: string): CatalogueNumber[] {
  const out: CatalogueNumber[] = []
  const op = /\bOp(?:us)?\.?\s*(\d+[a-z]?)(?:\s*,?\s*No\.?\s*(\d+))?/i.exec(title)
  if (op) out.push({ system: 'Op', number: op[2] ? `${op[1]} No. ${op[2]}` : op[1]! })
  for (const [system, re] of [
    ['K', /\bK(?:V)?\.?\s*(\d+[a-z]?)/],
    ['D', /\bD\.?\s*(\d+)\b/],
    ['Hob', /\bHob\.?\s*([IVX]+:\d+)/],
    ['B', /\bB\.?\s*(\d+)\b/],
    ['BWV', /\bBWV\s*(\d+)/],
    ['WoO', /\bWoO\s*(\d+)/],
  ] as const) {
    const m = re.exec(title)
    if (m) out.push({ system, number: m[1]! })
  }
  return out
}

/** "in D minor", "in E-flat major", "in B♭ major" → "D minor", "E♭ major". */
export function keyOf(title: string): string | undefined {
  const m = /\bin ([A-G])(?:[- ]?(flat|sharp|♭|♯))?\s+(major|minor)\b/i.exec(title)
  if (!m) return undefined
  const acc = !m[2] ? '' : /flat|♭/i.test(m[2]) ? '♭' : '♯'
  return `${m[1]!.toUpperCase()}${acc} ${m[3]!.toLowerCase()}`
}

function personFor(row: Record<string, string>, lib: Library): Person {
  const qid = row.wikidata
  const existing = [...lib.people.values()].find((p) => (qid && p.links?.wikidata === qid) || p.display === row.name)
  const [last, first] = row.path!.replace(/_/g, ' ').split(',').map((s) => s.trim())
  const person: Person = {
    ...existing,
    id: existing?.id ?? mint('p', lib),
    name: first ? `${last}, ${first}` : last!,
    display: row.name!,
    born: row.born ? Number(row.born) : existing?.born,
    died: row.died ? Number(row.died) : existing?.died,
    links: {
      ...existing?.links,
      ...(qid ? { wikidata: qid } : {}),
      ...(row.imslp ? { imslp: row.imslp } : {}),
      ...(row.wikipedia ? { wikipedia: row.wikipedia } : {}),
    },
  }
  savePerson(person, lib)
  return person
}

async function main() {
  const commit =
    process.argv[2] ??
    ((await (await fetch(`https://api.github.com/repos/${REPO}/commits/main`)).json()) as { sha: string }).sha
  console.log(`OpenScore String Quartets at ${commit.slice(0, 10)}`)
  const cache = `openscore-sq/${commit}`
  const table = async (name: string) => tsv((await get(rawUrl(commit, `data/${name}.tsv`), `${cache}/${name}.tsv`)).toString('utf8'))
  const composers = await table('composers')
  const sets = new Map((await table('sets')).map((s) => [s.id!, s]))
  const scores = await table('scores')
  const lib = load()
  const byComposerPath = new Map(composers.map((c) => [c.path!, c]))
  let added = 0
  let revised = 0
  const skipped: string[] = []

  for (const row of scores) {
    const file = `scores/${row.path}/sq${row.id}.mxl`
    let data: Buffer
    try {
      data = await get(rawUrl(commit, file), `${cache}/${file}`)
    } catch (e) {
      if ((e as { status?: number }).status === 404) {
        skipped.push(`${row.path} (no .mxl committed)`)
        continue
      }
      throw e
    }
    const facts = scoreFacts(musicXmlText(data))
    const composerRow = byComposerPath.get(row.path!.split('/')[0]!)
    if (!composerRow) throw new Error(`no composer row for ${row.path}`)
    const composer = personFor(composerRow, lib)
    const set = sets.get(row.set_id!)
    const existing = [...lib.versions.values()].find((v) => v.source.site === 'openscore' && v.source.id === row.id)
    const title = row.name!.replace(/\bNo\.(\d)/g, 'No. $1').replace(/\bOp\.(\d)/g, 'Op. $1')

    const work: Work = {
      ...(existing && lib.works.get(existing.work)),
      id: existing?.work ?? mint('w', lib),
      composers: [composer.id],
      title,
      catalogue: catalogueNumbers(title),
      key: keyOf(title),
      instrumentation: ['strings.violin', 'strings.violin', 'strings.viola', 'strings.cello'],
      ensemble: 'string-quartet',
      movements: set?.movements ? Number(set.movements) : undefined,
      genre: 'string quartet',
    }
    if (!work.catalogue?.length) delete work.catalogue
    if (!work.key) delete work.key
    saveWork(work, lib)

    const transcriber = facts.creators.find((c) => /^transcribed by/i.test(c.text))?.text.match(/^Transcribed by (.+?) from/i)?.[1]
    const imslpFile = (row.imslp || set?.imslp || '').replace(/^#/, '')
    const sha = sha256(data)
    const prev = existing?.revisions.at(-1)
    const revisions = existing?.revisions ?? []
    if (!prev || prev.sha256 !== sha) {
      revisions.push({
        rev: revisions.length + 1,
        sha256: sha,
        bytes: data.length,
        date: today,
        note: prev ? `OpenScore updated the score (commit ${commit.slice(0, 10)})` : 'Imported from OpenScore',
      })
      if (prev) revised++
      else added++
    }
    const version: Version = {
      id: existing?.id ?? mint('v', lib),
      work: work.id,
      kind: 'edition',
      ...(imslpFile
        ? { basedOn: { edition: `IMSLP file #${imslpFile}`, url: `https://imslp.org/wiki/Special:ReverseLookup/${imslpFile}` } }
        : {}),
      credits: [
        ...(transcriber ? [{ name: transcriber, role: 'encoder' as const }] : []),
        { name: 'OpenScore String Quartets', role: 'encoder' as const },
      ],
      source: {
        site: 'openscore',
        url: row.link!,
        id: row.id!,
        pinned: rawUrl(commit, file),
        retrieved: existing?.source.retrieved ?? today,
      },
      licence: {
        id: 'CC0-1.0',
        attribution: `OpenScore String Quartets${transcriber ? `, transcribed by ${transcriber}` : ''}`,
        statedAt: `https://github.com/${REPO}/blob/${commit}/LICENSE.txt`,
      },
      conversion: { method: 'musescore-export', tool: `MuseScore ${row.musescore_version}`, date: existing?.conversion.date ?? today },
      parts: facts.parts,
      bars: facts.bars,
      check: {
        level: existing?.check.level ?? 'auto',
        barsAddUp: `${facts.check.addUp}/${facts.check.total}`,
        ...(facts.check.off.length
          ? { exceptions: facts.check.off.map((o) => ({ part: o.part, bar: o.bar, note: `${o.got} of ${o.want} quarters` })) }
          : {}),
        date: today,
        ...(existing?.check.review ? { review: existing.check.review } : {}),
      },
      revisions,
    }
    saveVersion(version, lib)
    saveScore(version, data)
    process.stdout.write('.')
  }
  console.log(`\n${added} added, ${revised} revised, ${scores.length - added - revised - skipped.length} unchanged`)
  if (skipped.length) console.log(`Skipped ${skipped.length}:\n  ${skipped.join('\n  ')}`)
}

await main()
