/**
 * The AI review: a reader (a Claude session) looks over each imported score the way a musician would and records a
 * verdict. The machine checks catch what can be counted; this catches what has to be read: a wrong note in a scale,
 * a misplaced clef, a title that doesn't match the music, a page that doesn't look like its source.
 *
 *   node tools/review.ts packet <version> [--source file.pdf] [--pages 3-10]
 *       Write cache/review/<version>/: findings.md (the record, ranges, odd spellings, big leaps, ties to a different
 *       note, key and time changes, title and composer as the file has them) and page-N.png (the score as Verovio
 *       engraves it). With --source, the source's pages too (source-N.png), to compare side by side.
 *   node tools/review.ts record <version> <pass|issues> "<notes>" [--issue "<where>: <what>"] …
 *       Record the verdict on the version's current revision (check.review). A new revision needs a new review.
 *   node tools/review.ts status
 *       Versions with no review of their current revision, and reviews that found issues.
 *
 * The reviewer reads findings.md and every page (and the source, where there is one), then records "pass" with what
 * was looked at, or "issues" with each problem and where it is. Problems a reviewer finds are fixed in the source or
 * the importer and come back as a new revision; the review is never a place to excuse them.
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { DOMParser, type Element } from '@xmldom/xmldom'
import { INSTRUMENTS, instrumentFor, type Version } from './model.ts'
import { musicXmlText, scoreFacts } from './musicxml.ts'
import { load, path, saveVersion, type Library } from './store.ts'

/** The reviewer recorded with each verdict. */
const REVIEWER = 'Claude (claude-opus-5-5), AI review'

/** Written range a player can be expected to read, as MIDI numbers: anything outside is worth a look. */
const RANGES: Record<string, [number, number]> = {
  'strings.violin': [55, 100],
  'strings.viola': [48, 93],
  'strings.cello': [36, 84],
  'strings.contrabass': [40, 79],
  'keyboard.piano': [21, 108],
  'wind.flutes.flute': [59, 98],
  'wind.reed.oboe': [58, 93],
  'wind.reed.clarinet': [52, 96],
  'wind.reed.bassoon': [34, 76],
  'brass.french-horn': [42, 84],
  'brass.trumpet': [54, 84],
  'brass.trombone': [40, 77],
}

const STEPS: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }
const NAMES = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B']
const midiName = (m: number) => `${NAMES[m % 12]}${Math.floor(m / 12) - 1}`

const kids = (el: Element, name?: string) =>
  [...el.childNodes].filter((n): n is Element => n.nodeType === 1 && (!name || (n as Element).tagName === name))
const kid = (el: Element, name: string) => kids(el, name)[0]
const text = (el: Element | undefined) => el?.textContent?.trim() ?? ''

interface Where {
  part: string
  /** 1-based position of the bar in the part, then the number the file gives it (studies restart their numbers). */
  index: number
  bar: string
}
const at = (w: Where) => `${w.part}, bar ${w.bar} (#${w.index})`

/** What a reader should look at first, counted from the MusicXML. */
export function findings(xml: string): string[] {
  const doc = new DOMParser().parseFromString(xml, 'application/xml')
  const root = doc.documentElement!
  const names = new Map(kids(kid(root, 'part-list') ?? root, 'score-part').map((sp) => [sp.getAttribute('id') ?? '', text(kid(sp, 'part-name'))]))
  const out: string[] = []
  for (const part of kids(root, 'part')) {
    const name = names.get(part.getAttribute('id') ?? '') ?? '?'
    const instrument = instrumentFor(name)
    const range = instrument ? RANGES[instrument] : undefined
    let lo = 999
    let hi = -1
    let notes = 0
    const outside: string[] = []
    const odd: string[] = []
    const leaps: string[] = []
    const badTies: string[] = []
    const changes: string[] = []
    const empty: string[] = []
    const lastInVoice = new Map<string, { midi: number; tie: boolean; where: Where }>()
    const current = new Map<string, string>()
    for (const [i, m] of kids(part, 'measure').entries()) {
      const where: Where = { part: name, index: i + 1, bar: m.getAttribute('number') ?? '?' }
      let any = false
      for (const el of kids(m)) {
        if (el.tagName === 'attributes') {
          const key = kid(el, 'key')
          const time = kid(el, 'time')
          const clefs = kids(el, 'clef')
          // only real changes: a converter may restate the key or clef at each new section
          const bits = [
            key && `key ${text(kid(key, 'fifths'))}`,
            time && `time ${kids(time, 'beats').map(text).join('+')}/${text(kid(time, 'beat-type'))}`,
            ...clefs.map((c) => `clef ${text(kid(c, 'sign'))}${text(kid(c, 'line'))}`),
          ].filter((b): b is string => !!b && current.get(b.split(' ')[0]!) !== b)
          for (const b of bits) current.set(b.split(' ')[0]!, b)
          if (bits.length) changes.push(`bar ${where.bar} (#${where.index}): ${bits.join(', ')}`)
        }
        if (el.tagName !== 'note') continue
        any = true
        const pitch = kid(el, 'pitch')
        const voice = text(kid(el, 'voice')) || '1'
        if (!pitch) {
          if (!kid(el, 'chord')) lastInVoice.delete(voice)
          continue
        }
        const step = text(kid(pitch, 'step'))
        const alter = Number(text(kid(pitch, 'alter')) || 0)
        const midi = (Number(text(kid(pitch, 'octave'))) + 1) * 12 + STEPS[step]! + alter
        notes++
        lo = Math.min(lo, midi)
        hi = Math.max(hi, midi)
        if (range && (midi < range[0] || midi > range[1])) outside.push(`${midiName(midi)} at bar ${where.bar} (#${where.index})`)
        const spelled = `${step}${alter === 1 ? '♯' : alter === -1 ? '♭' : alter === 2 ? '𝄪' : alter === -2 ? '𝄫' : ''}`
        if (Math.abs(alter) === 2 || ['E♯', 'B♯', 'F♭', 'C♭'].includes(spelled)) odd.push(`${spelled} at bar ${where.bar} (#${where.index})`)
        const tied = kids(el, 'tie').some((t) => t.getAttribute('type') === 'start')
        if (kid(el, 'chord') || kid(el, 'grace')) continue
        const prev = lastInVoice.get(voice)
        if (prev) {
          if (prev.tie && prev.midi !== midi) badTies.push(`${midiName(prev.midi)} tied to ${midiName(midi)} at bar ${where.bar} (#${where.index})`)
          if (Math.abs(midi - prev.midi) > 16) leaps.push(`${midiName(prev.midi)} → ${midiName(midi)} at bar ${where.bar} (#${where.index})`)
        }
        lastInVoice.set(voice, { midi, tie: tied, where })
      }
      if (!any) empty.push(at(where))
    }
    const list = (label: string, items: string[], max = 12) =>
      items.length ? [`- ${label} (${items.length}): ${items.slice(0, max).join('; ')}${items.length > max ? '; …' : ''}`] : []
    out.push(
      `### ${name}${instrument ? ` (${INSTRUMENTS[instrument]!.name})` : ' (instrument not recognised)'}`,
      `- ${notes} notes, written ${notes ? `${midiName(lo)}–${midiName(hi)}` : '—'}${range ? `; expected ${midiName(range[0])}–${midiName(range[1])}` : ''}`,
      ...list('outside the expected range', outside),
      ...list('unusual spellings', odd),
      ...list('leaps over a tenth', leaps),
      ...list('ties to a different note', badTies),
      ...list('bars with no notes or rests', empty),
      ...list('key, time and clef', changes, 30),
      '',
    )
  }
  return out
}

/** Engrave the score with Verovio, as Segno does, and save each page as a PNG. */
/** Engraves the pages; returns, for each page, the bar numbers on it (as the file numbers them). */
async function engrave(xml: string, dir: string): Promise<string[][]> {
  const { default: createVerovioModule } = await import('verovio/wasm')
  const { VerovioToolkit } = await import('verovio/esm')
  const tk = new VerovioToolkit(await createVerovioModule())
  // square pages: Quick Look makes square images, and would crop a tall page
  tk.setOptions({ pageWidth: 2100, pageHeight: 2100, scale: 40, breaks: 'smart', breaksSmartSb: 0, footer: 'none', mnumInterval: 1, svgAdditionalAttribute: ['measure@n'] })
  if (!tk.loadData(xml)) throw new Error('Verovio could not read the score')
  const pages = tk.getPageCount()
  const bars: string[][] = []
  for (let p = 1; p <= pages; p++) {
    const svg = tk.renderToSVG(p)
    writeFileSync(`${dir}/page-${p}.svg`, svg)
    bars.push([...new Set([...svg.matchAll(/class="measure[^"]*"[^>]*data-n="([^"]+)"/g)].map((m) => m[1]!))])
  }
  toPng(dir, 'page-')
  return bars
}

/** SVG → PNG with Quick Look (macOS), 1600 pixels wide. */
function toPng(dir: string, prefix: string) {
  const svgs = readdirSync(dir).filter((f) => f.startsWith(prefix) && f.endsWith('.svg'))
  for (let i = 0; i < svgs.length; i += 20) {
    execFileSync('qlmanage', ['-t', '-s', '1600', '-o', dir, ...svgs.slice(i, i + 20).map((f) => `${dir}/${f}`)], { stdio: 'ignore' })
  }
  for (const f of svgs) {
    renameSync(`${dir}/${f}.png`, `${dir}/${f.replace(/\.svg$/, '.png')}`)
    rmSync(`${dir}/${f}`)
  }
}

function versionOf(id: string | undefined, lib: Library): Version {
  const v = id && lib.versions.get(id as Version['id'])
  if (!v) throw new Error(`no version ${id}`)
  return v
}

async function packet(id: string | undefined, args: string[]) {
  const lib = load()
  const v = versionOf(id, lib)
  const work = lib.works.get(v.work)!
  const xml = musicXmlText(readFileSync(path('versions', v.id, 'score.mxl')))
  const facts = scoreFacts(xml)
  const dir = path('cache', 'review', v.id)
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
  const pageBars = await engrave(xml, dir)
  const pages = pageBars.length
  const pagesWith = (bar: string) => pageBars.flatMap((b, i) => (b.includes(bar) ? [i + 1] : [])).join(',')
  const source = args[args.indexOf('--source') + 1]
  let sourcePages = 0
  if (args.includes('--source') && source) {
    const [first, last] = (args[args.indexOf('--pages') + 1] ?? '').split('-')
    execFileSync('pdftoppm', [
      '-png', '-r', '110',
      ...(args.includes('--pages') && first ? ['-f', first, '-l', last || first] : []),
      source, `${dir}/source`,
    ])
    sourcePages = readdirSync(dir).filter((f) => f.startsWith('source')).length
  }
  const composers = work.composers.map((c) => lib.people.get(c)?.display).join(', ')
  const md = [
    `# Review packet: ${work.title} (${v.id}, revision ${v.revisions.at(-1)!.rev})`,
    '',
    `- Work: ${work.title}${work.catalogue ? ` (${work.catalogue.map((c) => `${c.system} ${c.number}`).join(', ')})` : ''}, ${composers}; published ${work.published ?? '?'}; ${work.movements ?? '?'} movements`,
    `- Version: ${v.kind}${v.basedOn?.edition ? `, based on ${v.basedOn.edition}` : ''}; from ${v.source.site} (${v.source.url}); converted by ${v.conversion.method}`,
    `- Licence: ${v.licence.id}, "${v.licence.attribution}"`,
    `- The file says: title "${facts.title || facts.movementTitle}", composer "${facts.composer}", rights "${facts.rights}"`,
    `- Parts: ${facts.parts.map((p) => `${p.name} (${p.bars} bars)`).join(', ')}`,
    `- Bars that add up: ${facts.check.addUp}/${facts.check.total}${facts.check.off.length ? `; not: ${facts.check.off.slice(0, 20).map((o) => `${o.part} bar ${o.bar} (#${o.index}, page ${pagesWith(o.bar) || '?'}) ${o.got} of ${o.want}`).join('; ')}` : ''}`,
    `- Pages: ${pages} engraved (page-N.png)${sourcePages ? `, ${sourcePages} from the source (source-N.png)` : ', no source pages'}`,
    '',
    '## Bars on each page',
    '',
    ...pageBars.map((b, i) => `- page ${i + 1}: ${b.length ? `${b[0]}–${b.at(-1)}` : '—'}`),
    '',
    '## Look at',
    '',
    ...findings(xml),
    '## How to review',
    '',
    'Read every page. Check that the title, composer and part names match the music; that clefs, keys and time',
    'signatures are right where they change; that scales and patterns run without a wrong note; that the findings above',
    'are what the music means (a high note in a cadenza is fine; a cello part two octaves up is not). With source pages,',
    'compare them system by system. Then:',
    '',
    `    node tools/review.ts record ${v.id} pass "<what you looked at>"`,
    `    node tools/review.ts record ${v.id} issues "<summary>" --issue "<where>: <what>" …`,
    '',
  ].join('\n')
  writeFileSync(`${dir}/findings.md`, md)
  console.log(`${dir}/findings.md: ${pages} pages${sourcePages ? `, ${sourcePages} source pages` : ''}`)
}

function record(id: string | undefined, args: string[]) {
  const lib = load()
  const v = versionOf(id, lib)
  const verdict = args[0]
  const notes = args[1]
  if ((verdict !== 'pass' && verdict !== 'issues') || !notes) throw new Error('usage: record <version> <pass|issues> "<notes>" [--issue "…"]')
  const issues = args.flatMap((a, i) => (args[i - 1] === '--issue' ? [a] : []))
  if (verdict === 'issues' && !issues.length) throw new Error('say what the issues are: --issue "<where>: <what>"')
  v.check.review = {
    by: REVIEWER,
    date: new Date().toISOString().slice(0, 10),
    rev: v.revisions.at(-1)!.rev,
    verdict,
    notes,
    ...(issues.length ? { issues } : {}),
  }
  saveVersion(v, lib)
  console.log(`${v.id}: ${verdict}${issues.length ? `, ${issues.length} issues` : ''}`)
}

/** Versions whose current revision has no review, and reviews that found issues. */
export function reviewStatus(lib: Library) {
  const unreviewed: Version[] = []
  const issues: Version[] = []
  for (const v of lib.versions.values()) {
    const r = v.check.review
    if (!r || r.rev !== v.revisions.at(-1)?.rev) unreviewed.push(v)
    else if (r.verdict === 'issues') issues.push(v)
  }
  return { unreviewed, issues }
}

function status() {
  const lib = load()
  const { unreviewed, issues } = reviewStatus(lib)
  console.log(`${lib.versions.size - unreviewed.length}/${lib.versions.size} versions reviewed`)
  for (const v of issues) console.log(`  issues: ${v.id} ${lib.works.get(v.work)?.title}: ${v.check.review!.issues?.join('; ')}`)
  if (unreviewed.length) console.log(`Not reviewed: ${unreviewed.map((v) => v.id).join(' ')}`)
}

if (import.meta.main) {
  const [cmd, id, ...rest] = process.argv.slice(2)
  if (cmd === 'packet') await packet(id, rest)
  else if (cmd === 'record') record(id, rest)
  else if (cmd === 'status') status()
  else {
    console.error('usage: node tools/review.ts packet|record|status …')
    process.exit(1)
  }
}
