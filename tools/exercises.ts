/**
 * Segno's own practice exercises, generated here and dedicated to the public domain (CC0):
 *
 *   node tools/exercises.ts
 *
 * Warm-ups for coming back to an instrument: long tones, lip slurs, scales and tonguing. Starting with B♭ trumpet:
 * written pitch (as a trumpet player reads it), with the part's transposition so Segno's listener hears it right,
 * and valve fingerings over each note. Running it again changes nothing unless an exercise changes, which becomes a
 * new revision of the same version.
 */
import type { Person, Version, Work } from './model.ts'
import { makeMxl } from './mxl.ts'
import { musicXmlText, scoreFacts } from './musicxml.ts'
import { load, mint, saveScore, savePerson, saveVersion, saveWork, sha256, type Library } from './store.ts'

const today = new Date().toISOString().slice(0, 10)
const REPO = 'https://github.com/davidfig/segno-library'
const DIVISIONS = 4 // per quarter

// --- notes

interface Note {
  /** Written pitch as MIDI, or null for a rest. */
  midi: number | null
  /** In quarters. */
  quarters: number
  slur?: 'start' | 'stop'
  breath?: boolean
  fingering?: boolean
  dynamic?: string
  /** Set by `beams`. */
  beam?: 'begin' | 'continue' | 'end'
}

type Bar = Note[]

/** In C and the sharp keys: the names trumpet players read (C♯, E♭, F♯, A♭, B♭). */
const SHARP_NAMES = ['C', 'C', 'D', 'E', 'E', 'F', 'F', 'G', 'A', 'A', 'B', 'B']
const SHARP_ALTER = [0, 1, 0, -1, 0, 0, 1, 0, -1, 0, -1, 0]
const FLAT_NAMES = ['C', 'D', 'D', 'E', 'E', 'F', 'G', 'G', 'A', 'A', 'B', 'B']
const FLAT_ALTER = [0, -1, 0, -1, 0, 0, -1, 0, -1, 0, -1, 0]

/** Written B♭ trumpet valves for each written note, F♯3 up to G5. */
const VALVES: Record<number, string> = {
  54: '123', 55: '13', 56: '23', 57: '12', 58: '1', 59: '2',
  60: '0', 61: '123', 62: '13', 63: '23', 64: '12', 65: '1', 66: '2', 67: '0', 68: '23', 69: '12', 70: '1', 71: '2',
  72: '0', 73: '12', 74: '1', 75: '2', 76: '0', 77: '1', 78: '2', 79: '0',
}

const TYPES: [number, string, boolean][] = [
  [4, 'whole', false], [3, 'half', true], [2, 'half', false], [1.5, 'quarter', true], [1, 'quarter', false], [0.5, 'eighth', false],
]

const SHARP_ORDER = 'FCGDAEB'

/** A key's alteration for each step. */
function keyAlters(fifths: number): Record<string, number> {
  const alters: Record<string, number> = { C: 0, D: 0, E: 0, F: 0, G: 0, A: 0, B: 0 }
  for (let i = 0; i < Math.abs(fifths); i++) alters[fifths > 0 ? SHARP_ORDER[i]! : SHARP_ORDER[6 - i]!] = Math.sign(fifths)
  return alters
}

const ACCIDENTALS: Record<number, string> = { [-1]: 'flat', 0: 'natural', 1: 'sharp' }

/**
 * `shown` holds what each step and octave reads as so far in the bar (the key, then any accidental), so a note gets an
 * accidental only when it differs.
 */
function noteXml(n: Note, flats: boolean, shown: Map<string, number>, key: Record<string, number>): string {
  const [, type, dot] = TYPES.find(([q]) => q === n.quarters) ?? (() => { throw new Error(`no note type for ${n.quarters} quarters`) })()
  const duration = n.quarters * DIVISIONS
  const parts: string[] = []
  if (n.midi === null) {
    parts.push(`<rest${n.quarters === 4 ? ' measure="yes"' : ''}/>`, `<duration>${duration}</duration>`)
    if (n.quarters !== 4) parts.push(`<type>${type}</type>`)
  } else {
    const pc = n.midi % 12
    const step = (flats ? FLAT_NAMES : SHARP_NAMES)[pc]
    const alter = (flats ? FLAT_ALTER : SHARP_ALTER)[pc]
    const octave = Math.floor(n.midi / 12) - 1
    parts.push(`<pitch><step>${step}</step>${alter ? `<alter>${alter}</alter>` : ''}<octave>${octave}</octave></pitch>`)
    parts.push(`<duration>${duration}</duration>`, `<type>${type}</type>`)
    if (dot) parts.push('<dot/>')
    const was = shown.get(`${step}${octave}`) ?? key[step!]!
    if (alter !== was) {
      parts.push(`<accidental>${ACCIDENTALS[alter!]}</accidental>`)
      shown.set(`${step}${octave}`, alter!)
    }
    if (n.beam) parts.push(`<beam number="1">${n.beam}</beam>`)
    const notations: string[] = []
    if (n.slur) notations.push(`<slur type="${n.slur}" number="1"/>`)
    const tech = n.fingering && VALVES[n.midi] ? `<technical><fingering placement="above">${VALVES[n.midi]}</fingering></technical>` : ''
    if (tech) notations.push(tech)
    if (n.breath) notations.push('<articulations><breath-mark/></articulations>')
    if (notations.length) parts.push(`<notations>${notations.join('')}</notations>`)
  }
  return `<note>${parts.join('')}</note>`
}

/** Beam eighths in 4/4 the usual way: each half bar's run of two or more eighths together. */
function beams(bar: Bar): Bar {
  const out = bar.map((n) => ({ ...n, beam: undefined }) as Note)
  let at = 0
  let run: Note[] = []
  const flush = () => {
    if (run.length > 1) run.forEach((n, k) => (n.beam = k === 0 ? 'begin' : k === run.length - 1 ? 'end' : 'continue'))
    run = []
  }
  for (const n of out) {
    if (at % 2 === 0) flush()
    if (n.quarters === 0.5 && n.midi !== null) run.push(n)
    else flush()
    at += n.quarters
  }
  flush()
  return out
}

interface Exercise {
  key: string
  title: string
  aliases: string[]
  /** What it's for, shown as the subtitle. */
  about: string
  tempo: number
  /** Each bar with its key signature (fifths) when it changes. */
  bars: { notes: Bar; fifths?: number; text?: string }[]
}

function scoreXml(ex: Exercise): string {
  let fifths = 0
  const measures = ex.bars.map((bar, i) => {
    const flats = (bar.fifths ?? fifths) < 0
    const attrs: string[] = []
    if (i === 0) attrs.push(`<divisions>${DIVISIONS}</divisions>`)
    if (i === 0 || (bar.fifths !== undefined && bar.fifths !== fifths)) attrs.push(`<key><fifths>${bar.fifths ?? 0}</fifths></key>`)
    if (bar.fifths !== undefined) fifths = bar.fifths
    if (i === 0) {
      attrs.push('<time><beats>4</beats><beat-type>4</beat-type></time>')
      attrs.push('<transpose><diatonic>-1</diatonic><chromatic>-2</chromatic></transpose>')
      attrs.push('<clef><sign>G</sign><line>2</line></clef>')
    }
    const directions: string[] = []
    if (i === 0) {
      directions.push(
        `<direction placement="above"><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>${ex.tempo}</per-minute></metronome></direction-type><sound tempo="${ex.tempo}"/></direction>`,
      )
    }
    if (bar.text) directions.push(`<direction placement="above"><direction-type><words font-style="italic">${bar.text}</words></direction-type></direction>`)
    const dyn = bar.notes[0]?.dynamic
    if (dyn) directions.push(`<direction placement="below"><direction-type><dynamics><${dyn}/></dynamics></direction-type></direction>`)
    const last = i === ex.bars.length - 1 ? '<barline location="right"><bar-style>light-heavy</bar-style></barline>' : ''
    const shown = new Map<string, number>()
    const key = keyAlters(fifths)
    return `<measure number="${i + 1}">${attrs.length ? `<attributes>${attrs.join('')}</attributes>` : ''}${directions.join('')}${beams(bar.notes)
      .map((n) => noteXml(n, flats, shown, key))
      .join('')}${last}</measure>`
  })
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">
<score-partwise version="4.0">
<work><work-title>${ex.title}</work-title></work>
<identification><creator type="composer">Segno</creator><rights>Segno exercises · CC0 1.0</rights><encoding><software>segno-library tools/exercises.ts</software><encoding-date>${today}</encoding-date></encoding></identification>
<defaults><scaling><millimeters>7</millimeters><tenths>40</tenths></scaling><page-layout><page-height>1697</page-height><page-width>1200</page-width><page-margins type="both"><left-margin>80</left-margin><right-margin>80</right-margin><top-margin>80</top-margin><bottom-margin>80</bottom-margin></page-margins></page-layout></defaults>
<credit page="1"><credit-type>title</credit-type><credit-words default-x="600" default-y="1590" justify="center" valign="top" font-size="20">${ex.title}</credit-words></credit>
<credit page="1"><credit-type>subtitle</credit-type><credit-words default-x="600" default-y="1530" justify="center" valign="top" font-size="11">${ex.about}</credit-words></credit>
<credit page="1"><credit-type>composer</credit-type><credit-words default-x="1120" default-y="1480" justify="right" valign="bottom" font-size="11">Segno</credit-words></credit>
<part-list><score-part id="P1"><part-name>Trumpet in B♭</part-name><part-abbreviation>Tpt.</part-abbreviation><score-instrument id="P1-I1"><instrument-name>Trumpet in B♭</instrument-name><instrument-sound>brass.trumpet</instrument-sound></score-instrument></score-part></part-list>
<part id="P1">
${measures.join('\n')}
</part>
</score-partwise>
`
}

// --- the exercises (written pitch for B♭ trumpet; middle C = 60)

const note = (midi: number | null, quarters: number, more: Partial<Note> = {}): Note => ({ midi, quarters, fingering: midi !== null, ...more })
const rest = (quarters = 4): Note => ({ midi: null, quarters })

function longTones(): Exercise {
  // from middle G outwards: down to C, then up to C; each note held a bar, then a bar to breathe
  const down = [67, 66, 65, 64, 63, 62, 61, 60]
  const up = [67, 68, 69, 70, 71, 72]
  const bars: Exercise['bars'] = []
  for (const [i, m] of [...down, ...up].entries()) {
    bars.push({ notes: [note(m, 4, { dynamic: i === 0 || i === down.length ? 'mp' : undefined })], text: i === down.length ? 'Up from G' : undefined })
    bars.push({ notes: [rest()] })
  }
  bars[0]!.text = 'Down from G'
  return {
    key: 'trumpet-long-tones',
    title: 'Long Tones',
    aliases: ['long notes', 'warm-up', 'warm up', 'trumpet', 'beginner'],
    about: 'Warm-up for B♭ trumpet: a steady, even sound on each note, then breathe',
    tempo: 60,
    bars,
  }
}

/** Valve combinations and the open harmonics (written) on each: 2nd, 3rd and 4th partials. */
const SLUR_SERIES: [number, number, number][] = [
  [60, 67, 72], // 0
  [59, 66, 71], // 2
  [58, 65, 70], // 1
  [57, 64, 69], // 12
  [56, 63, 68], // 23
  [55, 62, 67], // 13
  [54, 61, 66], // 123
]

function lipSlurs(): Exercise {
  const bars: Exercise['bars'] = []
  for (const [low, mid] of SLUR_SERIES) {
    // two notes up and back under one slur, then a breath
    bars.push({ notes: [note(low, 2, { slur: 'start', dynamic: low === 60 ? 'mf' : undefined }), note(mid, 2, { fingering: false })] })
    bars.push({ notes: [note(low, 2, { slur: 'stop', fingering: false, breath: true }), rest(2)] })
  }
  for (const [low, mid, high] of SLUR_SERIES.slice(0, 5)) {
    bars.push({ notes: [note(low, 1, { slur: 'start' }), note(mid, 1, { fingering: false }), note(high, 1, { fingering: false }), note(mid, 1, { fingering: false })], text: low === 60 ? 'Three notes' : undefined })
    bars.push({ notes: [note(low, 2, { slur: 'stop', fingering: false }), rest(2)] })
  }
  return {
    key: 'trumpet-lip-slurs',
    title: 'Lip Slurs',
    aliases: ['flexibility', 'harmonics', 'warm-up', 'warm up', 'trumpet', 'beginner'],
    about: 'Warm-up for B♭ trumpet: change notes with the air and lips only, keeping the valves still',
    tempo: 72,
    bars,
  }
}

/** One octave up and down in quarters, ending on a half note: four bars. */
function scaleBars(tonic: number, fifths: number, name: string): Exercise['bars'] {
  const steps = [0, 2, 4, 5, 7, 9, 11, 12]
  const up = steps.map((s) => tonic + s)
  const down = [...up].reverse().slice(1) // B A G F E D C
  return [
    { notes: up.slice(0, 4).map((m, i) => note(m, 1, { dynamic: i === 0 ? 'mf' : undefined })), fifths, text: name },
    { notes: up.slice(4, 8).map((m) => note(m, 1)) },
    { notes: down.slice(0, 4).map((m) => note(m, 1)) },
    { notes: [note(down[4]!, 1), note(down[5]!, 1), note(down[6]!, 2, { breath: true })] },
  ]
}

function scales(): Exercise {
  return {
    key: 'trumpet-major-scales',
    title: 'Major Scales',
    aliases: ['scales', 'warm-up', 'trumpet', 'beginner', 'C major', 'F major', 'G major', 'B♭ major', 'D major'],
    about: 'For B♭ trumpet: one octave in the five easiest written keys',
    tempo: 80,
    bars: [
      ...scaleBars(60, 0, 'C major'),
      ...scaleBars(65, -1, 'F major'),
      ...scaleBars(67, 1, 'G major'),
      ...scaleBars(58, -2, 'B♭ major'),
      ...scaleBars(62, 2, 'D major'),
    ],
  }
}

function tonguing(): Exercise {
  const bars: Exercise['bars'] = []
  for (const [i, m] of [60, 62, 64, 65, 67, 65, 64, 62].entries()) {
    bars.push({ notes: [1, 1, 1, 1].map((q, k) => note(m, q, { fingering: k === 0, dynamic: i === 0 && k === 0 ? 'mf' : undefined })), text: i === 0 ? 'Short, light “tu”' : undefined })
    bars.push({ notes: Array.from({ length: 8 }, (_, k) => note(m, 0.5, { fingering: false, breath: k === 7 })) })
  }
  bars.push({ notes: [note(60, 4)] })
  return {
    key: 'trumpet-tonguing',
    title: 'Tonguing',
    aliases: ['articulation', 'single tonguing', 'warm-up', 'trumpet', 'beginner'],
    about: 'For B♭ trumpet: even quarters, then eighths, on each note from C to G and back',
    tempo: 72,
    bars,
  }
}

// --- writing them into the library

function segno(lib: Library): Person {
  const existing = [...lib.people.values()].find((p) => p.display === 'Segno')
  const person: Person = existing ?? { id: mint('p', lib), name: 'Segno', display: 'Segno', aliases: ['Segno exercises'] }
  savePerson(person, lib)
  return person
}

function main() {
  const lib = load()
  const composer = segno(lib)
  const statedAt = `${REPO}#licence`
  let added = 0
  let revised = 0
  for (const ex of [longTones(), lipSlurs(), scales(), tonguing()]) {
    const xml = scoreXml(ex)
    const facts = scoreFacts(xml)
    if (facts.check.off.length) throw new Error(`${ex.title}: bars don't add up: ${JSON.stringify(facts.check.off)}`)
    const data = makeMxl(xml, `${ex.key}.musicxml`)
    // the hash of the score text, not the ZIP, decides whether it changed
    const sha = sha256(data)
    const existing = [...lib.versions.values()].find((v) => v.source.site === 'segno' && v.source.id === ex.key)
    const work: Work = {
      ...(existing && lib.works.get(existing.work)),
      id: existing?.work ?? mint('w', lib),
      composers: [composer.id],
      title: ex.title,
      aliases: ex.aliases,
      composed: 2026,
      instrumentation: ['brass.trumpet'],
      ensemble: 'solo',
      genre: 'exercise',
      dedicated: { licence: 'CC0-1.0', statedAt },
    }
    saveWork(work, lib)
    const revisions = existing?.revisions ?? []
    const prev = revisions.at(-1)
    if (!prev || prev.sha256 !== sha) {
      revisions.push({ rev: revisions.length + 1, sha256: sha, bytes: data.length, date: today, note: prev ? 'Exercise changed' : 'Written' })
      if (prev) revised++
      else added++
    }
    const version: Version = {
      id: existing?.id ?? mint('v', lib),
      work: work.id,
      kind: 'edition',
      credits: [{ name: 'Segno', role: 'encoder' }],
      source: { site: 'segno', url: `${REPO}/blob/main/tools/exercises.ts`, id: ex.key, retrieved: existing?.source.retrieved ?? today },
      licence: { id: 'CC0-1.0', attribution: 'Segno exercises', statedAt },
      conversion: { method: 'generated', tool: 'tools/exercises.ts', date: existing?.conversion.date ?? today },
      parts: facts.parts,
      bars: facts.bars,
      check: {
        level: 'auto',
        barsAddUp: `${facts.check.addUp}/${facts.check.total}`,
        date: today,
        ...(existing?.check.review ? { review: existing.check.review } : {}),
      },
      revisions,
    }
    saveVersion(version, lib)
    saveScore(version, data)
    if (musicXmlText(data) !== xml) throw new Error(`${ex.title}: .mxl doesn't read back`)
  }
  console.log(`${added} added, ${revised} revised`)
}

main()
