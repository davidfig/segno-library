/**
 * Import books written in LilyPond: from Mutopia (downloaded and cached) or from sources/ in this repo (transcribed
 * here from a public-domain scan). LilyPond reads each file (tools/lilypond.ts); every \score becomes a numbered
 * section of one MusicXML file, and the file is checked note for note against what LilyPond heard.
 *
 *   node tools/import-lilypond.ts [key …]
 *
 * Running it again changes nothing unless the source changed, which becomes a new revision of the same version.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { lilypondEvents, lyHeader, measures, musicXml, scoreHeadings, verify } from './lilypond.ts'
import type { Credit, Person, Version, Work } from './model.ts'
import { makeMxl } from './mxl.ts'
import { musicXmlText, scoreFacts } from './musicxml.ts'
import { load, mint, path, saveScore, savePerson, saveVersion, saveWork, sha256, type Library } from './store.ts'

const REPO = 'https://github.com/davidfig/segno-library'
const today = new Date().toISOString().slice(0, 10)

interface PersonInfo {
  name: string
  display: string
  born: number
  died: number
  wikidata?: string
}

interface Book {
  key: string
  /** A Mutopia file (downloaded once into cache/) or a path in this repo. */
  ly: { url: string } | { file: string }
  composer: PersonInfo
  /** In a score of several staves, the one to take: its context id or part of its instrument name. */
  staff?: string
  /** Only these \score blocks (0-based), when the file has others: the same music for other instruments. */
  scores?: number[]
  work: Omit<Work, 'id' | 'composers' | 'instrumentation' | 'ensemble'>
  subtitle?: string
  part: { name: string; abbreviation: string; sound: string; transpose?: { diatonic: number; chromatic: number } }
  version: Pick<Version, 'kind' | 'basedOn' | 'credits' | 'source' | 'licence'> & { check?: Partial<Version['check']> }
  rights: string
}

const TRUMPET = { name: 'Trumpet in B♭', abbreviation: 'Tpt.', sound: 'brass.trumpet', transpose: { diatonic: -1, chromatic: -2 } }

/** A Mutopia file's source record. */
function mutopia(id: string, path: string): Book['version']['source'] {
  return {
    site: 'mutopia',
    url: `https://www.mutopiaproject.org/cgibin/piece-info.cgi?id=${id}`,
    id,
    pinned: `https://www.mutopiaproject.org/ftp/${path}`,
    retrieved: today,
  }
}

const BOOKS: Book[] = [
  {
    key: 'arban-first-studies',
    ly: { url: 'https://www.mutopiaproject.org/ftp/ArbanJB/Arban_first/Arban_first.ly' },
    composer: { name: 'Arban, Jean-Baptiste', display: 'Jean-Baptiste Arban', born: 1825, died: 1889, wikidata: 'Q542616' },
    work: {
      title: 'Method for the Cornet: First Studies',
      aliases: ['Arban', 'Arban method', 'Complete Conservatory Method', 'Grande méthode complète pour cornet à pistons et de saxhorn', 'First Studies', 'trumpet', 'cornet', 'studies'],
      published: 1864,
      publishedSource: {
        url: 'https://en.wikipedia.org/wiki/Jean-Baptiste_Arban',
        publisher: 'Paris',
        note: 'Grande méthode complète pour cornet à pistons et de saxhorn, first published in Paris in 1864. Mutopia copied the Carl Fischer edition of 1893.',
        checked: '2026-12-06',
      },
      movements: 50,
      genre: 'studies',
      era: 'Romantic',
      links: { mutopia: 'https://www.mutopiaproject.org/cgibin/piece-info.cgi?id=1842' },
    },
    subtitle: 'The first 50 studies, for cornet or trumpet in B♭',
    part: TRUMPET,
    version: {
      kind: 'edition',
      basedOn: { edition: 'Carl Fischer, New York, 1893', year: 1893 },
      credits: [
        { name: 'Michael Firbank', role: 'encoder' },
        { name: 'Mutopia Project', role: 'encoder' },
      ],
      source: {
        site: 'mutopia',
        url: 'https://www.mutopiaproject.org/cgibin/piece-info.cgi?id=1842',
        id: '1842',
        pinned: 'https://www.mutopiaproject.org/ftp/ArbanJB/Arban_first/Arban_first.ly',
        retrieved: today,
      },
      licence: {
        id: 'PD',
        attribution: 'Mutopia Project, typeset by Michael Firbank',
        statedAt: 'https://www.mutopiaproject.org/cgibin/piece-info.cgi?id=1842',
      },
    },
    rights: 'Mutopia Project, typeset by Michael Firbank · Public domain',
  },
  {
    key: 'clarke-technical-studies',
    ly: { file: 'sources/clarke-technical-studies/clarke-technical-studies.ly' },
    composer: { name: 'Clarke, Herbert L.', display: 'Herbert L. Clarke', born: 1867, died: 1945, wikidata: 'Q3364503' },
    work: {
      title: 'Technical Studies for the Cornet',
      aliases: ['Clarke', 'Clarke studies', 'Technical Studies', 'Second Series', 'trumpet', 'cornet', 'studies'],
      published: 1912,
      publishedSource: {
        url: 'https://hdl.handle.net/1802/28663',
        publisher: 'L. B. Clarke, Elkhart',
        note: 'Sibley Music Library copy of the first edition (H.L.C. II 49), marked No Copyright – United States.',
        checked: '2026-12-06',
      },
      genre: 'studies',
      era: 'Modern',
    },
    subtitle: 'Second Series · First and Second Studies with Etudes I and II (Nos. 1–45); more to come',
    part: TRUMPET,
    version: {
      kind: 'transcription',
      basedOn: { edition: 'L. B. Clarke, Elkhart, 1912 (H.L.C. II 49)', year: 1912, url: 'https://hdl.handle.net/1802/28663' },
      credits: [{ name: 'Segno', role: 'transcriber' }],
      source: {
        site: 'segno',
        url: `${REPO}/blob/main/sources/clarke-technical-studies/clarke-technical-studies.ly`,
        id: 'clarke-technical-studies',
        retrieved: today,
      },
      licence: { id: 'CC0-1.0', attribution: 'Segno, transcribed from the 1912 edition', statedAt: `${REPO}#licence` },
      check: { level: 'proofread', notes: 'Nos. 1–45 compared bar by bar with the Sibley scan.' },
    },
    rights: 'Transcribed by Segno from the 1912 edition · CC0 1.0',
  },
  {
    key: 'bist-du-bei-mir',
    ly: { url: 'https://www.mutopiaproject.org/ftp/BachJS/BWV508/BistDuBeiMir/BistDuBeiMir.ly' },
    composer: { name: 'Stölzel, Gottfried Heinrich', display: 'Gottfried Heinrich Stölzel', born: 1690, died: 1749, wikidata: 'Q544385' },
    work: {
      title: 'Bist du bei mir',
      aliases: ['Bach', 'BWV 508', 'Anna Magdalena notebook', 'aria', 'trumpet'],
      catalogue: [{ system: 'BWV', number: '508' }],
      genre: 'aria',
      era: 'Baroque',
      links: { mutopia: 'https://www.mutopiaproject.org/cgibin/piece-info.cgi?id=257' },
    },
    subtitle: 'Aria, arranged for trumpet (long attributed to J. S. Bach, BWV 508)',
    part: TRUMPET,
    version: {
      kind: 'arrangement',
      credits: [
        { name: 'Shamim Mohamed', role: 'arranger' },
        { name: 'Mutopia Project', role: 'encoder' },
      ],
      source: mutopia('257', 'BachJS/BWV508/BistDuBeiMir/BistDuBeiMir.ly'),
      licence: { id: 'PD', attribution: 'Mutopia Project, arranged by Shamim Mohamed', statedAt: 'https://www.mutopiaproject.org/cgibin/piece-info.cgi?id=257' },
    },
    rights: 'Mutopia Project, arranged by Shamim Mohamed · Public domain',
  },
  {
    key: 'ave-maria-gounod',
    ly: { url: 'https://www.mutopiaproject.org/ftp/GounodC/AveMaria/AveMaria.ly' },
    composer: { name: 'Gounod, Charles', display: 'Charles Gounod', born: 1818, died: 1893, wikidata: 'Q180278' },
    work: {
      title: 'Ave Maria',
      aliases: ['Bach–Gounod', 'Méditation sur le premier prélude de piano de S. Bach', 'Bach Gounod Ave Maria', 'trumpet'],
      composed: 1853,
      genre: 'song',
      era: 'Romantic',
      links: { mutopia: 'https://www.mutopiaproject.org/cgibin/piece-info.cgi?id=256' },
    },
    subtitle: 'The melody over Bach’s Prelude in C, arranged for trumpet (the accompaniment is not included)',
    part: TRUMPET,
    version: {
      kind: 'arrangement',
      credits: [
        { name: 'Shamim Mohamed', role: 'arranger' },
        { name: 'Mutopia Project', role: 'encoder' },
      ],
      source: mutopia('256', 'GounodC/AveMaria/AveMaria.ly'),
      licence: { id: 'PD', attribution: 'Mutopia Project, arranged by Shamim Mohamed', statedAt: 'https://www.mutopiaproject.org/cgibin/piece-info.cgi?id=256' },
    },
    rights: 'Mutopia Project, arranged by Shamim Mohamed · Public domain',
  },
  {
    key: 'la-rejouissance',
    ly: { url: 'https://www.mutopiaproject.org/ftp/HandelGF/BWV351/LaRej/LaRej.ly' },
    staff: 'Trpt',
    composer: { name: 'Handel, George Frideric', display: 'George Frideric Handel', born: 1685, died: 1759, wikidata: 'Q7302' },
    work: {
      title: 'La Réjouissance (Music for the Royal Fireworks)',
      aliases: ['Royal Fireworks', 'Music for the Royal Fireworks', 'HWV 351', 'Feuerwerksmusik', 'trumpet'],
      catalogue: [{ system: 'HWV', number: '351' }],
      composed: 1749,
      genre: 'suite',
      era: 'Baroque',
      links: { mutopia: 'https://www.mutopiaproject.org/cgibin/piece-info.cgi?id=1864' },
    },
    subtitle: 'Trumpet part of an arrangement for trumpet and organ (the organ part is not included)',
    part: TRUMPET,
    version: {
      kind: 'arrangement',
      basedOn: { edition: 'an IMSLP edition (Mutopia names no edition)' },
      credits: [
        { name: 'Cyprien Lecourt', role: 'arranger' },
        { name: 'Mutopia Project', role: 'encoder' },
      ],
      source: mutopia('1864', 'HandelGF/BWV351/LaRej/LaRej.ly'),
      licence: { id: 'PD', attribution: 'Mutopia Project, arranged by Cyprien Lecourt', statedAt: 'https://www.mutopiaproject.org/cgibin/piece-info.cgi?id=1864' },
    },
    rights: 'Mutopia Project, arranged by Cyprien Lecourt · Public domain',
  },
  {
    key: 'wedding-music-brown',
    ly: { url: 'https://www.mutopiaproject.org/ftp/BrownCJ/wedding/wedding.ly' },
    // the file's second \score is the trumpet part on its own (the others: with organ, and the flute version)
    scores: [1],
    composer: { name: 'Brown, Chris', display: 'Chris Brown', born: 1947, died: 2016 },
    work: {
      title: 'Wedding Music',
      aliases: ['C. J. Brown', 'trumpet and organ', 'wedding', 'trumpet'],
      composed: 2015,
      genre: 'occasional piece',
      era: 'Modern',
      links: { mutopia: 'https://www.mutopiaproject.org/cgibin/piece-info.cgi?id=2044' },
      // Mutopia takes a modern work only under a licence its copyright holder agreed to; the page says the composer
      // gave permission, and the typesetter is the son it was written for
      dedicated: { licence: 'CC-BY-4.0', statedAt: 'https://www.mutopiaproject.org/cgibin/piece-info.cgi?id=2044' },
    },
    subtitle: 'For trumpet and organ (2015): the trumpet part (the organ part is not included)',
    part: TRUMPET,
    version: {
      kind: 'edition',
      basedOn: { edition: 'the composer’s manuscript, typeset with his permission', year: 2015 },
      credits: [
        { name: 'Silas Brown', role: 'engraver' },
        { name: 'Mutopia Project', role: 'encoder' },
      ],
      source: mutopia('2044', 'BrownCJ/wedding/wedding.ly'),
      licence: { id: 'CC-BY-4.0', attribution: 'Chris Brown, Wedding Music; typeset by Silas Brown for the Mutopia Project', statedAt: 'https://www.mutopiaproject.org/cgibin/piece-info.cgi?id=2044' },
    },
    rights: 'Chris Brown · typeset by Silas Brown, Mutopia Project · CC BY 4.0',
  },
]

async function lyFile(book: Book): Promise<string> {
  if ('file' in book.ly) return path(book.ly.file)
  const file = path('cache', 'mutopia', new URL(book.ly.url).pathname.split('/').pop()!)
  if (!existsSync(file)) {
    const res = await fetch(book.ly.url)
    if (!res.ok) throw new Error(`${res.status} ${book.ly.url}`)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, Buffer.from(await res.arrayBuffer()))
  }
  return file
}

function personFor(info: PersonInfo, lib: Library): Person {
  const existing = [...lib.people.values()].find((p) => (info.wikidata && p.links?.wikidata === info.wikidata) || p.display === info.display)
  const person: Person = {
    ...existing,
    id: existing?.id ?? mint('p', lib),
    name: info.name,
    display: info.display,
    born: info.born,
    died: info.died,
    links: { ...existing?.links, ...(info.wikidata ? { wikidata: info.wikidata } : {}) },
  }
  savePerson(person, lib)
  return person
}

async function main() {
  const only = process.argv.slice(2)
  const lib = load()
  const lilypond = execFileSync('lilypond', ['--version'], { encoding: 'utf8' }).split('\n')[0]!.replace(/^GNU /, '')
  for (const book of BOOKS.filter((b) => !only.length || only.includes(b.key))) {
    const file = await lyFile(book)
    const ly = readFileSync(file, 'utf8')
    const head = lyHeader(ly)
    const allHeadings = scoreHeadings(ly)
    const all = lilypondEvents(file, book.staff)
    if (allHeadings.length !== all.length) throw new Error(`${book.key}: ${allHeadings.length} \\score blocks but LilyPond made ${all.length}`)
    const keep = (_: unknown, i: number) => !book.scores || book.scores.includes(i)
    const scores = all.filter(keep)
    const headings = allHeadings.filter(keep)
    const sections = scores.map((s, i) => ({ heading: scores.length > 1 ? (headings[i] ?? String(i + 1)) : undefined, measures: measures(s) }))
    const composer = personFor(book.composer, lib)
    const xml = musicXml(sections, {
      title: book.work.title,
      subtitle: book.subtitle,
      composer: composer.display,
      rights: book.rights,
      part: book.part,
      software: `${lilypond} and segno-library tools/lilypond.ts`,
    })
    const diffs = verify(scores, xml)
    if (diffs.length) throw new Error(`${book.key}: the MusicXML differs from LilyPond:\n  ${diffs.join('\n  ')}`)
    const facts = scoreFacts(xml)
    const data = makeMxl(xml, `${book.key}.musicxml`)
    if (musicXmlText(data) !== xml) throw new Error(`${book.key}: .mxl doesn't read back`)
    const sha = sha256(data)
    const existing = [...lib.versions.values()].find((v) => v.source.site === book.version.source.site && v.source.id === book.version.source.id)
    const work: Work = {
      ...(existing && lib.works.get(existing.work)),
      ...book.work,
      id: existing?.work ?? mint('w', lib),
      composers: [composer.id],
      instrumentation: ['brass.trumpet'],
      ensemble: 'solo',
    }
    saveWork(work, lib)
    const revisions = existing?.revisions ?? []
    const prev = revisions.at(-1)
    let what = 'unchanged'
    if (!prev || prev.sha256 !== sha) {
      revisions.push({ rev: revisions.length + 1, sha256: sha, bytes: data.length, date: today, note: prev ? 'Source or converter changed' : `Converted from LilyPond (${head.title ?? book.work.title})` })
      what = prev ? 'revised' : 'added'
    }
    const version: Version = {
      id: existing?.id ?? mint('v', lib),
      work: work.id,
      ...book.version,
      credits: book.version.credits as Credit[],
      source: { ...book.version.source, retrieved: existing?.source.retrieved ?? book.version.source.retrieved },
      conversion: { method: 'lilypond', tool: `${lilypond}, tools/lilypond.ts`, date: existing?.conversion.date ?? today },
      parts: facts.parts,
      bars: facts.bars,
      check: {
        level: book.version.check?.level ?? 'auto',
        barsAddUp: `${facts.check.addUp}/${facts.check.total}`,
        ...(facts.check.off.length
          ? { exceptions: facts.check.off.map((o) => ({ part: o.part, bar: o.bar, note: `${o.got} of ${o.want} quarters` })) }
          : {}),
        date: today,
        ...(book.version.check?.notes ? { notes: book.version.check.notes } : {}),
        ...(existing?.check.review ? { review: existing.check.review } : {}),
      },
      revisions,
    }
    saveVersion(version, lib)
    saveScore(version, data)
    console.log(`${book.key}: ${what}, ${sections.length} sections, ${facts.bars} bars, ${facts.check.addUp}/${facts.check.total} add up`)
  }
}

await main()
