/**
 * LilyPond → MusicXML. LilyPond itself reads the source (so \transpose, \relative, variables and repeats all come out
 * as LilyPond means them), and tools/ly/segno-events.ly writes every musical event it hears; this file turns those
 * events into MusicXML. One-staff, one-voice music (studies, solos, parts) is what it's for: chords come through,
 * a second voice or staff doesn't.
 *
 *   node tools/lilypond.ts <file.ly> [out.musicxml]     convert and report (each \score becomes a numbered section)
 */
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { ROOT } from './store.ts'

// --- fractions

type Frac = [number, number]
const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : Math.abs(a))
const lcm = (a: number, b: number) => (a / gcd(a, b)) * b
const frac = (n: number, d = 1): Frac => {
  const g = gcd(n, d) || 1
  return d < 0 ? [-n / g, -d / g] : [n / g, d / g]
}
const parseFrac = (s: string): Frac => {
  const [n, d] = s.split('/').map(Number)
  return frac(n!, d ?? 1)
}
const add = (a: Frac, b: Frac) => frac(a[0] * b[1] + b[0] * a[1], a[1] * b[1])
const sub = (a: Frac, b: Frac) => frac(a[0] * b[1] - b[0] * a[1], a[1] * b[1])
const mul = (a: Frac, b: Frac) => frac(a[0] * b[0], a[1] * b[1])
const cmp = (a: Frac, b: Frac) => a[0] * b[1] - b[0] * a[1]
const isZero = (a: Frac) => a[0] === 0

// --- reading the events

export interface LyEvent {
  kind: string
  /** In whole notes; grace notes carry `grace` (negative) as well. */
  at: Frac
  grace?: Frac
  bar: number
  /** Where in its bar, in whole notes. */
  pos: Frac
  fields: string[]
}

export type LyScore = LyEvent[]

/** Run LilyPond on a file and return each \score's events. */
/** LilyPond's events for each \\score; with `staff`, only that staff's (its context id or part of its instrument name). */
export function lilypondEvents(file: string, staff?: string): LyScore[] {
  const dir = mkdtempSync(join(tmpdir(), 'segno-ly-'))
  try {
    const src = join(dir, basename(file))
    copyFileSync(file, src)
    // bring old syntax up to this LilyPond; it rewrites the file in place and says nothing useful when there's nothing to do
    try {
      execFileSync('convert-ly', ['-e', src], { stdio: 'pipe' })
    } catch {
      // convert-ly fails on files that are already current: carry on with the file as it is
    }
    const events = join(dir, 'events.tsv')
    execFileSync(
      'lilypond',
      ['-dinclude-settings=' + join(ROOT, 'tools/ly/segno-events.ly'), '-dno-print-pages', '-dno-point-and-click', '-o', join(dir, 'out'), src],
      { cwd: dir, stdio: 'pipe', env: { ...process.env, SEGNO_EVENTS: events, SEGNO_STAFF: staff ?? '' } },
    )
    return parseEvents(readFileSync(events, 'utf8'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

export function parseEvents(text: string): LyScore[] {
  const scores: LyScore[] = []
  for (const line of text.split('\n')) {
    if (!line) continue
    const [kind, moment, bar, pos, ...fields] = line.split('\t')
    if (kind === 'score') {
      scores.push([])
      continue
    }
    const [main, grace] = moment!.split('g')
    scores.at(-1)!.push({
      kind: kind!,
      at: parseFrac(main!),
      ...(grace ? { grace: parseFrac(grace) } : {}),
      bar: Number(bar),
      pos: parseFrac(pos!),
      fields,
    })
  }
  return scores
}

// --- from events to bars

interface LyNote {
  /** null for a rest. */
  pitch: { step: number; alter: number; octave: number }[] | null
  log: number
  dots: number
  /** In whole notes, with any tuplet factor. */
  length: Frac
  grace: boolean
  measureRest: boolean
  tie?: boolean
  tiedFrom?: boolean
  slurs: ('start' | 'stop')[]
  articulations: string[]
  fingering?: { text: string; dir: number }
  texts: { text: string; dir: number }[]
  dynamics: string[]
  wedges: ('crescendo' | 'diminuendo' | 'stop')[]
  tuplet?: 'start' | 'stop' | 'both'
  breath?: boolean
  dashes?: 'start' | 'stop'
  /** What a line of dashes starts with: a valve number or words ("or 3"). */
  dashText?: string
  beam?: string[]
}

interface LyMeasure {
  notes: LyNote[]
  time?: [number, number]
  key?: number
  clef?: { sign: string; line: number; octave: number }
  barline?: string
  repeatStart?: boolean
  repeatEnd?: boolean
  ending?: { number: string; type: 'start' | 'stop' | 'discontinue' }
  /** The number of the ending that stops here. */
  endingStop?: string
  /** `hidden`: the metronome mark is for playback only (LilyPond's Score.tempoHideNote). */
  tempo?: { log?: number; dots: number; count?: string; hidden?: boolean; text?: string }
  /** Shorter than its time signature at the start (a pickup). */
  pickup?: boolean
  length: Frac
  timeNow: [number, number]
  /** The first of a run of whole-bar rests that LilyPond wrote as one (R1*4): how many bars it covers. */
  multiRest?: number
  /** Marks over the start of the bar: a rehearsal mark, a segno, a coda, words. */
  marks?: { kind: 'rehearsal' | 'segno' | 'coda' | 'words'; text: string }[]
  /** Words at the end of the bar, at its bar line: "Fine", "D.S. al Fine". */
  endMarks?: string[]
}

/** Marks LilyPond prints at the bar line where something ends, so they belong to the bar before. */
const END_MARK = /^(fine|d\.\s*[cs]\.|da capo|dal segno|to coda|al coda)/i

const VALVES = /^[0-3](?:\s*[0-3])*$/

function emptyNote(): Omit<LyNote, 'pitch' | 'log' | 'dots' | 'length' | 'grace' | 'measureRest'> {
  return { slurs: [], articulations: [], texts: [], dynamics: [], wedges: [] }
}

/** One \score's events as bars. */
export function measures(score: LyScore): LyMeasure[] {
  const out: LyMeasure[] = []
  const byBar = new Map<number, LyMeasure>()
  let time: [number, number] = [4, 4]
  const measureFor = (bar: number): LyMeasure => {
    let m = byBar.get(bar)
    if (!m) {
      m = { notes: [], length: frac(0), timeNow: time }
      byBar.set(bar, m)
      out.push(m)
    }
    return m
  }
  // group into timesteps: everything at one moment
  const steps: LyEvent[][] = []
  for (const e of score) {
    const last = steps.at(-1)?.[0]
    if (last && cmp(last.at, e.at) === 0 && (last.grace ? e.grace && cmp(last.grace, e.grace) === 0 : !e.grace)) steps.at(-1)!.push(e)
    else steps.push([e])
  }
  let lastNotes: LyNote[] = []
  let lastMeasure: LyMeasure | undefined
  let pendingTie: LyNote[] = []
  let pendingSpanText: string | undefined
  let ending: string | undefined
  for (const step of steps) {
    // what belongs to the time before this moment: breaths, a tuplet's end, a bar line
    for (const e of step) {
      if (e.kind === 'breathe') for (const n of lastNotes.slice(0, 1)) n.breath = true
      if (e.kind === 'tuplet' && e.fields[0] === '1') for (const n of lastNotes.slice(0, 1)) n.tuplet = n.tuplet === 'start' ? 'both' : 'stop'
      if (e.kind === 'bar' && lastMeasure) {
        const target = isZero(e.pos) ? lastMeasure : measureFor(e.bar)
        target.barline = e.fields[0]
      }
      if (e.kind === 'repeat' && e.fields[0] === 'end-repeat' && lastMeasure) lastMeasure.repeatEnd = true
      if (e.kind === 'volta' && e.fields[0] === '#f' && lastMeasure) lastMeasure.endingStop = ending ?? '1'
      if (e.kind === 'mark') {
        const text = e.fields.slice(1).join(' ').trim()
        const kind = e.fields[0] === 'words' && /scripts\.segno/.test(text) ? 'segno' : e.fields[0] === 'words' && /scripts\.coda/.test(text) ? 'coda' : (e.fields[0] as 'rehearsal' | 'segno' | 'coda' | 'words')
        if (kind === 'words' && END_MARK.test(text) && isZero(e.pos) && lastMeasure) (lastMeasure.endMarks ??= []).push(text)
        else if (kind !== 'words' || text) (measureFor(e.pos[0] < 0 ? e.bar - 0.5 : e.bar).marks ??= []).push({ kind, text: kind === 'segno' || kind === 'coda' ? '' : text })
      }
    }
    const time_ = step.find((e) => e.kind === 'time')
    if (time_) time = [Number(time_.fields[0]), Number(time_.fields[1])]
    const notes: LyNote[] = []
    let measure: LyMeasure | undefined
    for (const e of step) {
      if (e.kind !== 'note' && e.kind !== 'rest' && e.kind !== 'mmrest') continue
      // LilyPond keeps the bar number through a \partial pickup and counts its position below zero
      measure ??= measureFor(e.pos[0] < 0 ? e.bar - 0.5 : e.bar)
      if (e.pos[0] < 0) measure.pickup = true
      const [step_, alter, octave, log, dots, length] =
        e.kind === 'note' ? e.fields : [null, null, null, ...e.fields]
      const n: LyNote = {
        ...emptyNote(),
        pitch: e.kind === 'note' ? [{ step: Number(step_), alter: Number(parseFrac(alter!)[0]) / parseFrac(alter!)[1], octave: Number(octave) }] : null,
        log: Number(log),
        dots: Number(dots),
        length: parseFrac(length!),
        grace: !!e.grace,
        measureRest: e.kind === 'mmrest',
      }
      // a second note at the same moment is a chord: fold it into the first
      const chordWith = notes.find((x) => x.pitch && n.pitch && cmp(x.length, n.length) === 0)
      if (chordWith && n.pitch) chordWith.pitch!.push(...n.pitch)
      else notes.push(n)
    }
    const first = notes[0]
    const MARKS = new Set(['time', 'key', 'clef', 'tempo', 'repeat', 'volta'])
    for (const e of step) {
      // marks at a moment with no note (a final bar line, a repeat's end) don't start a bar of their own
      const m = measure ?? (MARKS.has(e.kind) && !(e.kind === 'repeat' && e.fields[0] === 'end-repeat') && !(e.kind === 'volta' && e.fields[0] === '#f') ? measureFor(e.pos[0] < 0 ? e.bar - 0.5 : e.bar) : undefined)
      if (m) switch (e.kind) {
        case 'time':
          m.time = time
          m.timeNow = time
          break
        case 'key':
          m.key = Number(e.fields[0])
          break
        case 'clef': {
          const [glyph, position, octave] = e.fields
          const sign = /F/.test(glyph!) ? 'F' : /C/.test(glyph!) ? 'C' : /percussion/.test(glyph!) ? 'percussion' : 'G'
          m.clef = { sign, line: Number(position) / 2 + 3, octave: Math.round(Number(octave) / 7) }
          break
        }
        case 'tempo': {
          const [log, dots, count, hide, ...text] = e.fields
          m.tempo = { log: log ? Number(log) : undefined, dots: Number(dots || 0), count: count || undefined, hidden: hide === '#t', text: text.join(' ').trim() || undefined }
          break
        }
        case 'repeat':
          if (e.fields[0] === 'start-repeat') m.repeatStart = true
          break
        case 'volta':
          if (e.fields[0] !== '#f') {
            ending = e.fields[0]!.replace(/[^\d,]/g, '') || '1'
            m.ending = { number: ending, type: 'start' }
          }
          break
      }
      if (!first) continue
      switch (e.kind) {
        case 'tie':
          first.tie = true
          break
        case 'slur':
          first.slurs.push(e.fields[0] === '-1' ? 'start' : 'stop')
          break
        case 'artic':
          first.articulations.push(e.fields[0]!)
          break
        case 'finger':
          first.fingering = { text: e.fields[0]!, dir: 1 }
          break
        case 'text': {
          const dir = Number(e.fields[0])
          const text = e.fields.slice(1).join(' ').trim()
          if (!text) break
          if (VALVES.test(text) && !first.fingering) first.fingering = { text: text.replace(/\s+/g, ''), dir: dir || 1 }
          else first.texts.push({ text, dir })
          break
        }
        case 'dynamic':
          first.dynamics.push(e.fields[0]!)
          break
        case 'cresc':
        case 'decresc':
          first.wedges.push(e.fields[0] === '1' ? 'stop' : e.kind === 'cresc' ? 'crescendo' : 'diminuendo')
          break
        case 'tuplet':
          if (e.fields[0] === '-1') first.tuplet = 'start'
          break
        case 'span':
          if (e.fields[0] === '-1') {
            pendingSpanText = e.fields.slice(1).join(' ').trim()
            first.dashes = 'start'
            // the text and its line go in one direction: Verovio draws dashes only after words (valve numbers too)
            first.dashText = VALVES.test(pendingSpanText) ? pendingSpanText.replace(/\s+/g, '') : pendingSpanText
          } else first.dashes = 'stop'
          break
      }
    }
    if (!measure || !notes.length) continue
    // ties: a note tied from the one before
    for (const n of notes) {
      if (n.pitch && pendingTie.some((p) => p.pitch?.some((a) => n.pitch!.some((b) => a.step === b.step && a.octave === b.octave)))) n.tiedFrom = true
    }
    // LilyPond draws no tie to a different note (a `~` meant as a slur), so neither do we
    if (!first?.grace) {
      for (const p of pendingTie) {
        if (!notes.some((n) => n.pitch?.some((b) => p.pitch?.some((a) => a.step === b.step && a.octave === b.octave)))) p.tie = false
      }
    }
    // a first bar that starts late is a pickup too (\set Timing.measurePosition, or a partial without \partial)
    if (measure.notes.length === 0 && out.length === 1 && step[0]!.pos[0] > 0 && !step[0]!.grace) measure.pickup = true
    measure.notes.push(...notes)
    for (const n of notes) if (!n.grace) measure.length = add(measure.length, n.length)
    lastMeasure = measure
    if (!first?.grace) {
      lastNotes = notes
      pendingTie = notes.filter((n) => n.tie)
    }
  }
  return splitMultiRests(out)
}

/**
 * LilyPond hears R1*4 as one rest four bars long, in one bar. Write it as four bars of rest: the first says how many
 * there are (a multi-bar rest), and the bar's marks go to the first bar (key, time, tempo, a repeat or ending that
 * starts) or the last (a bar line, a repeat or ending that stops).
 */
function splitMultiRests(measures: LyMeasure[]): LyMeasure[] {
  const out: LyMeasure[] = []
  for (const m of measures) {
    const bar = frac(m.timeNow[0], m.timeNow[1])
    const rest = m.notes.length === 1 && m.notes[0]!.measureRest ? m.notes[0]! : undefined
    const count = rest && cmp(m.length, bar) > 0 ? (m.length[0] * bar[1]) / (m.length[1] * bar[0]) : 1
    if (!rest || !Number.isInteger(count) || count < 2) {
      out.push(m)
      continue
    }
    for (let k = 0; k < count; k++) {
      const firstBar = k === 0
      const lastBar = k === count - 1
      out.push({
        notes: [{ ...rest, length: bar, ...(firstBar ? {} : { texts: [], dynamics: [], wedges: [], slurs: [], articulations: [] }) }],
        length: bar,
        timeNow: m.timeNow,
        ...(firstBar ? { time: m.time, key: m.key, clef: m.clef, tempo: m.tempo, repeatStart: m.repeatStart, ending: m.ending, multiRest: count, marks: m.marks } : {}),
        ...(lastBar ? { barline: m.barline, repeatEnd: m.repeatEnd, endingStop: m.endingStop, endMarks: m.endMarks } : {}),
      })
    }
  }
  return out
}

// --- writing MusicXML

const STEPS = 'CDEFGAB'
const TYPES: Record<number, string> = { [-1]: 'breve', 0: 'whole', 1: 'half', 2: 'quarter', 3: 'eighth', 4: '16th', 5: '32nd', 6: '64th' }
const BARLINES: Record<string, string> = {
  '||': 'light-light',
  '|.': 'light-heavy',
  '.|': 'heavy-light',
  '.': 'heavy',
  '!': 'dashed',
  ';': 'dotted',
  "'": 'tick',
  ':|.': 'light-heavy',
  '.|:': 'heavy-light',
  ':..:': 'light-light',
  ':|.|:': 'light-heavy',
}
const ARTICULATIONS: Record<string, string> = {
  accent: 'accent',
  staccato: 'staccato',
  staccatissimo: 'staccatissimo',
  tenuto: 'tenuto',
  portato: 'detached-legato',
  marcato: 'strong-accent',
  espressivo: 'stress',
}
const ORNAMENTS: Record<string, string> = { trill: 'trill-mark', turn: 'turn', reverseturn: 'inverted-turn', prall: 'inverted-mordent', mordent: 'mordent' }
const TECHNICAL: Record<string, string> = { open: 'open-string', stopped: 'stopped', snappizzicato: 'snap-pizzicato', upbow: 'up-bow', downbow: 'down-bow' }
const DYNAMICS = new Set(['ppppp', 'pppp', 'ppp', 'pp', 'p', 'mp', 'mf', 'f', 'ff', 'fff', 'ffff', 'fffff', 'fp', 'sf', 'sfz', 'sfp', 'sfpp', 'rfz', 'rf', 'fz', 'pf'])

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** Accidentals to print: an alteration that differs from the key or from what's earlier in the bar. */
function accidentals(m: LyMeasure, key: number): Map<object, string> {
  const shown = new Map<object, string>()
  const keyAlter = (step: number) => {
    const sharps = [3, 0, 4, 1, 5, 2, 6]
    const flats = [6, 2, 5, 1, 4, 0, 3]
    if (key > 0 && sharps.slice(0, key).includes(step)) return 1
    if (key < 0 && flats.slice(0, -key).includes(step)) return -1
    return 0
  }
  const inBar = new Map<string, number>()
  for (const n of m.notes) {
    for (const p of n.pitch ?? []) {
      const where = `${p.step}/${p.octave}`
      const now = inBar.get(where) ?? keyAlter(p.step)
      if (p.alter !== now && !n.tiedFrom) {
        shown.set(p, p.alter === 0 ? 'natural' : p.alter === 1 ? 'sharp' : p.alter === -1 ? 'flat' : p.alter === 2 ? 'double-sharp' : p.alter === -2 ? 'flat-flat' : p.alter === 0.5 ? 'quarter-sharp' : 'quarter-flat')
      }
      inBar.set(where, p.alter)
    }
  }
  return shown
}

/** Beams, as LilyPond would draw them by default for common times: eighths by beat (by half bar in 2/4 and 4/4). */
function beams(m: LyMeasure) {
  const [num, den] = m.timeNow
  const compound = den === 8 && num % 3 === 0 && num > 3
  const beat: Frac = compound ? frac(3, 8) : frac(1, den)
  const eighthGroup: Frac = (num === 4 || num === 2) && den === 4 ? frac(1, 2) : num === 3 && den === 4 ? frac(3, 4) : beat
  let at: Frac = m.pickup ? sub(frac(num, den), m.length) : frac(0)
  let group: LyNote[] = []
  let groupIndex = -1
  const flush = () => {
    if (group.length > 1) {
      for (const [k, n] of group.entries()) {
        const levels: string[] = []
        const level1 = k === 0 ? 'begin' : k === group.length - 1 ? 'end' : 'continue'
        levels.push(level1)
        for (let lvl = 2; lvl <= 4; lvl++) {
          if (n.log < lvl + 2) break
          const prev = group[k - 1]
          const next = group[k + 1]
          const prevHas = prev && prev.log >= lvl + 2
          const nextHas = next && next.log >= lvl + 2
          levels.push(prevHas && nextHas ? 'continue' : prevHas ? 'end' : nextHas ? 'begin' : k === 0 ? 'forward hook' : 'backward hook')
        }
        n.beam = levels
      }
    }
    group = []
  }
  for (const n of m.notes) {
    if (n.grace) continue
    const shortest = n.log >= 4 ? beat : eighthGroup
    const idx = Math.floor((at[0] / at[1]) / (shortest[0] / shortest[1]) + 1e-9)
    if (idx !== groupIndex) flush()
    groupIndex = idx
    if (n.pitch && n.log >= 3) group.push(n)
    else flush()
    at = add(at, n.length)
  }
  flush()
}

export interface Section {
  /** The heading over its first bar ("1", "No. 12", "Study 3"); none for a single piece. */
  heading?: string
  measures: LyMeasure[]
}

export interface ScoreMeta {
  title: string
  subtitle?: string
  composer: string
  rights: string
  part: { name: string; abbreviation: string; sound: string; transpose?: { diatonic: number; chromatic: number } }
  software: string
}

export function musicXml(sections: Section[], meta: ScoreMeta, today = new Date().toISOString().slice(0, 10)): string {
  let divisions = 1
  for (const s of sections) for (const m of s.measures) for (const n of m.notes) if (!n.grace) divisions = lcm(divisions, mul(n.length, frac(4))[1])
  const dur = (f: Frac) => {
    const q = mul(f, frac(4 * divisions))
    if (q[1] !== 1) throw new Error(`duration ${f.join('/')} doesn't fit ${divisions} divisions`)
    return q[0]
  }
  const parts: string[] = []
  let key = 0
  let time: [number, number] | undefined
  let clef = ''
  let first = true
  for (const section of sections) {
    let number = 0
    for (const [i, m] of section.measures.entries()) {
      beams(m)
      if (m.key !== undefined) key = m.key
      const acc = accidentals(m, key)
      const pickup = i === 0 && m.pickup
      if (!pickup) number++
      const x: string[] = []
      x.push(`<measure number="${pickup ? 0 : number}"${pickup ? ' implicit="yes"' : ''}>`)
      if (i === 0 && !first) x.push('<print new-system="yes"/>')
      if ((m.repeatStart && i > 0) || m.ending) {
        x.push(`<barline location="left">${m.repeatStart && i > 0 ? '<bar-style>heavy-light</bar-style>' : ''}${m.ending ? `<ending number="${m.ending.number}" type="start">${m.ending.number}.</ending>` : ''}${m.repeatStart && i > 0 ? '<repeat direction="forward"/>' : ''}</barline>`)
      }
      const attrs: string[] = []
      if (first) attrs.push(`<divisions>${divisions}</divisions>`)
      if (first || m.key !== undefined) attrs.push(`<key><fifths>${m.key ?? key}</fifths></key>`)
      if (m.time && (first || m.time.join('/') !== time?.join('/'))) {
        attrs.push(`<time><beats>${m.time[0]}</beats><beat-type>${m.time[1]}</beat-type></time>`)
        time = m.time
      }
      if (first && meta.part.transpose) {
        attrs.push(`<transpose><diatonic>${meta.part.transpose.diatonic}</diatonic><chromatic>${meta.part.transpose.chromatic}</chromatic></transpose>`)
      }
      if (m.clef) {
        const c = `<clef><sign>${m.clef.sign}</sign><line>${m.clef.line}</line>${m.clef.octave ? `<clef-octave-change>${m.clef.octave}</clef-octave-change>` : ''}</clef>`
        if (c !== clef || first) attrs.push(c)
        clef = c
      }
      if (attrs.length) x.push(`<attributes>${attrs.join('')}</attributes>`)
      if (i === 0 && section.heading) {
        x.push(`<direction placement="above"><direction-type><words font-weight="bold" font-size="12">${esc(section.heading)}</words></direction-type></direction>`)
      }
      for (const mark of m.marks ?? []) {
        const type =
          mark.kind === 'rehearsal' ? `<rehearsal font-weight="bold">${esc(mark.text)}</rehearsal>` : mark.kind === 'segno' ? '<segno/>' : mark.kind === 'coda' ? '<coda/>' : `<words>${esc(mark.text)}</words>`
        x.push(`<direction placement="above"><direction-type>${type}</direction-type></direction>`)
      }
      if (m.tempo) {
        const t = m.tempo
        const types: string[] = []
        if (t.text) types.push(`<direction-type><words font-weight="bold">${esc(t.text)}</words></direction-type>`)
        const [lo, hi] = (t.count ?? '').split('-').map(Number)
        if (t.log !== undefined && lo && !t.hidden) {
          types.push(`<direction-type><metronome><beat-unit>${TYPES[t.log]}</beat-unit>${'<beat-unit-dot/>'.repeat(t.dots)}<per-minute>${hi ? `${lo}–${hi}` : lo}</per-minute></metronome></direction-type>`)
        }
        // playback speed, in quarters a minute
        const quarters = lo && t.log !== undefined ? Math.round(lo * (4 / 2 ** t.log) * (2 - 1 / 2 ** t.dots)) : undefined
        if (types.length) x.push(`<direction placement="above">${types.join('')}${quarters ? `<sound tempo="${quarters}"/>` : ''}</direction>`)
        else if (quarters) x.push(`<sound tempo="${quarters}"/>`)
      }
      first = false
      for (const n of m.notes) {
        for (const t of n.texts) {
          x.push(`<direction placement="${t.dir < 0 ? 'below' : 'above'}"><direction-type><words${t.dir < 0 ? '' : ' font-style="italic"'}>${esc(t.text)}</words></direction-type></direction>`)
        }
        for (const d of n.dynamics) {
          x.push(`<direction placement="below"><direction-type>${DYNAMICS.has(d) ? `<dynamics><${d}/></dynamics>` : `<words font-style="italic">${esc(d)}</words>`}</direction-type></direction>`)
        }
        if (n.wedges.includes('stop')) x.push(`<direction placement="below"><direction-type><wedge type="stop"/></direction-type></direction>`)
        for (const w of n.wedges.filter((w) => w !== 'stop')) x.push(`<direction placement="below"><direction-type><wedge type="${w}"/></direction-type></direction>`)
        if (n.dashes) {
          const valves = !!n.dashText && /^[0-3]+$/.test(n.dashText)
          const style = valves ? ' font-style="normal" font-weight="bold"' : ''
          const words = n.dashText ? `<direction-type><words${style}>${esc(n.dashText)}</words></direction-type>` : ''
          x.push(`<direction placement="below">${words}<direction-type><dashes type="${n.dashes}" number="1"/></direction-type></direction>`)
        }
        const pitches = n.pitch ?? [null]
        for (const [k, p] of pitches.entries()) {
          const e: string[] = ['<note>']
          if (n.grace) e.push('<grace slash="yes"/>')
          if (k > 0) e.push('<chord/>')
          if (p) {
            e.push(`<pitch><step>${STEPS[p.step]}</step>${p.alter ? `<alter>${p.alter}</alter>` : ''}<octave>${p.octave}</octave></pitch>`)
          } else e.push(n.measureRest || (m.notes.length === 1 && !m.pickup) ? '<rest measure="yes"/>' : '<rest/>')
          if (!n.grace) e.push(`<duration>${dur(n.length)}</duration>`)
          if (n.tiedFrom) e.push('<tie type="stop"/>')
          if (n.tie) e.push('<tie type="start"/>')
          if (!(p === null && (n.measureRest || (m.notes.length === 1 && !m.pickup)))) e.push(`<type>${TYPES[n.log] ?? 'quarter'}</type>`)
          for (let d = 0; d < n.dots; d++) e.push('<dot/>')
          if (p && acc.has(p)) e.push(`<accidental>${acc.get(p)}</accidental>`)
          const nominal = mul(frac(1, 2 ** n.log), frac(2 ** (n.dots + 1) - 1, 2 ** n.dots))
          const factor = frac(n.length[0] * nominal[1], n.length[1] * nominal[0])
          if (!n.grace && cmp(factor, frac(1)) !== 0) {
            e.push(`<time-modification><actual-notes>${factor[1]}</actual-notes><normal-notes>${factor[0]}</normal-notes></time-modification>`)
          }
          if (k === 0) for (const [lvl, b] of (n.beam ?? []).entries()) e.push(`<beam number="${lvl + 1}">${b}</beam>`)
          const nt: string[] = []
          if (n.tiedFrom) nt.push('<tied type="stop"/>')
          if (n.tie) nt.push('<tied type="start"/>')
          if (k === 0) {
            for (const s of n.slurs.filter((s) => s === 'stop')) nt.push(`<slur type="${s}" number="1"/>`)
            for (const s of n.slurs.filter((s) => s === 'start')) nt.push(`<slur type="${s}" number="1"/>`)
            if (n.tuplet === 'start' || n.tuplet === 'both') nt.push('<tuplet type="start" bracket="no"/>')
            if (n.tuplet === 'stop' || n.tuplet === 'both') nt.push('<tuplet type="stop"/>')
            const arts = n.articulations.map((a) => ARTICULATIONS[a]).filter(Boolean)
            if (n.breath) arts.push('breath-mark')
            if (arts.length) nt.push(`<articulations>${arts.map((a) => `<${a}/>`).join('')}</articulations>`)
            const orns = n.articulations.map((a) => ORNAMENTS[a]).filter(Boolean)
            if (orns.length) nt.push(`<ornaments>${orns.map((a) => `<${a}/>`).join('')}</ornaments>`)
            const tech = n.articulations.map((a) => TECHNICAL[a]).filter(Boolean).map((a) => `<${a}/>`)
            if (n.fingering) tech.push(`<fingering placement="${n.fingering.dir < 0 ? 'below' : 'above'}">${esc(n.fingering.text)}</fingering>`)
            if (tech.length) nt.push(`<technical>${tech.join('')}</technical>`)
            if (n.articulations.includes('fermata')) nt.push('<fermata type="upright"/>')
          }
          if (nt.length) e.push(`<notations>${nt.join('')}</notations>`)
          e.push('</note>')
          // a multi-bar rest goes in <attributes> of its own, after the bar's directions: sharing one with the clef makes
          // Verovio draw the clef again after the rest, and directions after it are lost
          if (m.multiRest) x.push(`<attributes><measure-style><multiple-rest>${m.multiRest}</multiple-rest></measure-style></attributes>`)
          x.push(e.join(''))
        }
      }
      const last = i === section.measures.length - 1
      for (const text of m.endMarks ?? []) {
        x.push(`<direction placement="above"><direction-type><words halign="right" font-style="italic">${esc(text)}</words></direction-type></direction>`)
      }
      const style = m.barline ? BARLINES[m.barline] : last ? 'light-heavy' : undefined
      if (style || m.repeatEnd || m.endingStop || m.barline?.startsWith(':')) {
        const repeat = m.repeatEnd || m.barline?.startsWith(':')
        x.push(`<barline location="right">${style ? `<bar-style>${style}</bar-style>` : repeat ? '<bar-style>light-heavy</bar-style>' : ''}${m.endingStop ? `<ending number="${m.endingStop}" type="stop"/>` : ''}${repeat ? '<repeat direction="backward"/>' : ''}</barline>`)
      }
      x.push('</measure>')
      parts.push(x.join(''))
    }
  }
  const t = meta.part.transpose
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">
<score-partwise version="4.0">
<work><work-title>${esc(meta.title)}</work-title></work>
<identification><creator type="composer">${esc(meta.composer)}</creator><rights>${esc(meta.rights)}</rights><encoding><software>${esc(meta.software)}</software><encoding-date>${today}</encoding-date></encoding></identification>
<defaults><scaling><millimeters>7</millimeters><tenths>40</tenths></scaling><page-layout><page-height>1697</page-height><page-width>1200</page-width><page-margins type="both"><left-margin>80</left-margin><right-margin>80</right-margin><top-margin>80</top-margin><bottom-margin>80</bottom-margin></page-margins></page-layout></defaults>
<credit page="1"><credit-type>title</credit-type><credit-words default-x="600" default-y="1590" justify="center" valign="top" font-size="20">${esc(meta.title)}</credit-words></credit>
${meta.subtitle ? `<credit page="1"><credit-type>subtitle</credit-type><credit-words default-x="600" default-y="1530" justify="center" valign="top" font-size="11">${esc(meta.subtitle)}</credit-words></credit>\n` : ''}<credit page="1"><credit-type>composer</credit-type><credit-words default-x="1120" default-y="1480" justify="right" valign="bottom" font-size="11">${esc(meta.composer)}</credit-words></credit>
<part-list><score-part id="P1"><part-name>${esc(meta.part.name)}</part-name><part-abbreviation>${esc(meta.part.abbreviation)}</part-abbreviation><score-instrument id="P1-I1"><instrument-name>${esc(meta.part.name)}</instrument-name><instrument-sound>${meta.part.sound}</instrument-sound></score-instrument></score-part></part-list>
<part id="P1">
${parts.join('\n')}
</part>
</score-partwise>
`.replace(t ? '' : /<transpose>.*?<\/transpose>/, '')
}

/**
 * Read the MusicXML back and hold it against LilyPond's own events: every note's pitch (as MIDI) and length, in order.
 * Returns the first differences, or an empty list when they agree.
 */
export function verify(scores: LyScore[], xml: string): string[] {
  const want: string[] = []
  for (const score of scores) {
    for (const e of score) {
      if (e.grace) continue
      if (e.kind === 'note') {
        const [st, alter, octave, , , length] = e.fields
        const a = parseFrac(alter!)
        want.push(`${(Number(octave) + 1) * 12 + [0, 2, 4, 5, 7, 9, 11][Number(st)]! + a[0] / a[1]}@${e.at.join('/')}:${parseFrac(length!).join('/')}`)
      } else if (e.kind === 'rest' || e.kind === 'mmrest') want.push(`r@${e.at.join('/')}:${parseFrac(e.fields[2]!).join('/')}`)
    }
  }
  const got: string[] = []
  const divisions = Number(/<divisions>(\d+)<\/divisions>/.exec(xml)![1])
  let at: Frac = frac(0)
  let sectionStart: Frac = frac(0)
  let sectionEnd: Frac = frac(0)
  let last: Frac = frac(0)
  for (const m of xml.matchAll(/<measure [^>]*>([\s\S]*?)<\/measure>/g)) {
    if (m[1]!.includes('<print new-system="yes"/>')) {
      sectionStart = sectionEnd
      at = frac(0)
    }
    for (const n of m[1]!.matchAll(/<note>([\s\S]*?)<\/note>/g)) {
      const body = n[1]!
      if (body.includes('<grace')) continue
      const length = frac(Number(/<duration>(\d+)/.exec(body)![1]), divisions * 4)
      const start = body.includes('<chord/>') ? last : at
      const p = /<step>(\w)<\/step>(?:<alter>([-\d.]+)<\/alter>)?<octave>(\d+)/.exec(body)
      const midi = p ? (Number(p[3]) + 1) * 12 + [0, 2, 4, 5, 7, 9, 11]['CDEFGAB'.indexOf(p[1]!)]! + Number(p[2] ?? 0) : null
      got.push(`${midi ?? 'r'}@${start.join('/')}:${length.join('/')}`)
      if (!body.includes('<chord/>')) {
        last = at
        at = add(at, length)
        sectionEnd = add(sectionStart, at)
      }
    }
  }
  // chords were folded into one note per pitch on both sides; compare as sorted multisets per section-relative moment
  // a run of rests one after another is the same silence however it's split (R1*4 is written as four bars)
  const key = (list: string[]) => {
    const merged: string[] = []
    for (const item of list) {
      const prev = merged.at(-1)
      const p = prev && /^r@(-?\d+)\/(\d+):(\d+)\/(\d+)$/.exec(prev)
      const c = /^r@(-?\d+)\/(\d+):(\d+)\/(\d+)$/.exec(item)
      if (p && c) {
        const end = add(frac(Number(p[1]), Number(p[2])), frac(Number(p[3]), Number(p[4])))
        if (cmp(end, frac(Number(c[1]), Number(c[2]))) === 0) {
          const length = add(frac(Number(p[3]), Number(p[4])), frac(Number(c[3]), Number(c[4])))
          merged[merged.length - 1] = `r@${p[1]}/${p[2]}:${length.join('/')}`
          continue
        }
      }
      merged.push(item)
    }
    return merged
  }
  const a = key(want)
  const b = key(got)
  const diffs: string[] = []
  for (let i = 0; i < Math.max(a.length, b.length) && diffs.length < 10; i++) {
    if (a[i] !== b[i]) diffs.push(`#${i}: LilyPond ${a[i] ?? '-'}, MusicXML ${b[i] ?? '-'}`)
  }
  return diffs
}

/** The `piece = "…"` of each \score's own \header, in order (for numbering sections). */
export function scoreHeadings(ly: string): (string | undefined)[] {
  const out: (string | undefined)[] = []
  const starts = [...ly.matchAll(/^[^%\n]*?\\score\s*\{/gm)].map((m) => m.index!)
  for (const [i, start] of starts.entries()) {
    const body = ly.slice(start, starts[i + 1] ?? ly.length)
    out.push(/\bpiece\s*=\s*"([^"]*)"/.exec(body)?.[1])
  }
  return out
}

/** The top-level \header fields. */
export function lyHeader(ly: string): Record<string, string> {
  const head = /\\header\s*\{([\s\S]*?)\n\}/.exec(ly)?.[1] ?? ''
  return Object.fromEntries([...head.matchAll(/^\s*(\w+)\s*=\s*"((?:[^"\\]|\\.)*)"/gm)].map((m) => [m[1]!, m[2]!]))
}

if (import.meta.main) {
  const [file, out] = process.argv.slice(2)
  if (!file) {
    console.log('node tools/lilypond.ts <file.ly> [out.musicxml]')
    process.exit(1)
  }
  const ly = readFileSync(file, 'utf8')
  const head = lyHeader(ly)
  const headings = scoreHeadings(ly)
  const scores = lilypondEvents(file, process.env.SEGNO_STAFF)
  const sections = scores.map((s, i) => ({ heading: scores.length > 1 ? (headings[i] ?? String(i + 1)) : undefined, measures: measures(s) }))
  const xml = musicXml(sections, {
    title: head.title ?? basename(file),
    composer: head.composer ?? '',
    rights: head.copyright ?? '',
    part: { name: head.instrument ?? 'Part', abbreviation: '', sound: 'brass.trumpet' },
    software: 'segno-library tools/lilypond.ts',
  })
  console.log(`${scores.length} scores, ${sections.reduce((n, s) => n + s.measures.length, 0)} bars`)
  const diffs = verify(scores, xml)
  console.log(diffs.length ? `Differs from LilyPond:\n  ${diffs.join('\n  ')}` : 'Every note matches LilyPond')
  if (out) writeFileSync(out, xml)
}
