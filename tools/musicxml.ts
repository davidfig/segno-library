/**
 * Reading a score for the catalogue: the MusicXML inside an .mxl, its title and composer, its parts, and the
 * bar-length check (every bar must add up to its time signature).
 */
import { inflateRawSync } from 'node:zlib'
import { DOMParser, type Element } from '@xmldom/xmldom'
import { instrumentFor } from './model.ts'

/** The files in a ZIP, by name. Reads the central directory, so sizes are right even with data descriptors. */
export function unzip(buf: Buffer): Map<string, Buffer> {
  let eocd = buf.length - 22
  while (eocd >= 0 && buf.readUInt32LE(eocd) !== 0x06054b50) eocd--
  if (eocd < 0) throw new Error('not a ZIP file')
  const count = buf.readUInt16LE(eocd + 10)
  let at = buf.readUInt32LE(eocd + 16)
  const files = new Map<string, Buffer>()
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(at) !== 0x02014b50) throw new Error('bad ZIP central directory')
    const method = buf.readUInt16LE(at + 10)
    const size = buf.readUInt32LE(at + 20)
    const nameLen = buf.readUInt16LE(at + 28)
    const extraLen = buf.readUInt16LE(at + 30)
    const commentLen = buf.readUInt16LE(at + 32)
    const local = buf.readUInt32LE(at + 42)
    const name = buf.toString('utf8', at + 46, at + 46 + nameLen)
    const dataAt = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28)
    const data = buf.subarray(dataAt, dataAt + size)
    files.set(name, method === 0 ? data : inflateRawSync(data))
    at += 46 + nameLen + extraLen + commentLen
  }
  return files
}

/** The MusicXML text in an .mxl (the root file container.xml names), or the file itself if it's plain XML. */
export function musicXmlText(buf: Buffer): string {
  if (buf.readUInt32LE(0) !== 0x04034b50) return decode(buf)
  const files = unzip(buf)
  const container = files.get('META-INF/container.xml')
  let path: string | undefined
  if (container) path = /full-path="([^"]+)"/.exec(decode(container))?.[1]
  path ??= [...files.keys()].find((n) => !n.includes('/') && /\.(xml|musicxml)$/i.test(n))
  const file = path && files.get(path)
  if (!file) throw new Error('no score in the .mxl')
  return decode(file)
}

function decode(b: Buffer): string {
  if (b[0] === 0xff && b[1] === 0xfe) return b.toString('utf16le')
  if (b[0] === 0xfe && b[1] === 0xff) return Buffer.from(b).swap16().toString('utf16le')
  return b.toString('utf8')
}

export interface ScoreFacts {
  title: string
  movementTitle: string
  composer: string
  /** <creator type="arranger"> and the like, as written. */
  creators: { type: string; text: string }[]
  rights: string
  parts: { id: string; name: string; instrument?: string; bars: number }[]
  /** Bars in the longest part. */
  bars: number
  check: { total: number; addUp: number; off: { part: string; bar: string; index: number; got: number; want: number }[] }
}

const kids = (el: Element, name: string) => [...el.childNodes].filter((n): n is Element => n.nodeType === 1 && (n as Element).tagName === name)
const kid = (el: Element, name: string) => kids(el, name)[0]
const text = (el: Element | undefined) => el?.textContent?.trim() ?? ''

export function scoreFacts(xml: string): ScoreFacts {
  const doc = new DOMParser().parseFromString(xml, 'application/xml')
  const root = doc.documentElement
  if (!root || root.tagName !== 'score-partwise') throw new Error(`not a partwise MusicXML score (${root?.tagName})`)
  const work = kid(root, 'work')
  const ident = kid(root, 'identification')
  const creators = ident ? kids(ident, 'creator').map((c) => ({ type: c.getAttribute('type') ?? '', text: text(c) })) : []
  const partList = kid(root, 'part-list')
  const names = new Map(
    (partList ? kids(partList, 'score-part') : []).map((sp) => [sp.getAttribute('id') ?? '', text(kid(sp, 'part-name'))]),
  )
  const parts: ScoreFacts['parts'] = []
  const check: ScoreFacts['check'] = { total: 0, addUp: 0, off: [] }
  for (const part of kids(root, 'part')) {
    const id = part.getAttribute('id') ?? ''
    const name = names.get(id) ?? id
    const measures = kids(part, 'measure')
    parts.push({ id, name, instrument: instrumentFor(name), bars: measures.length })
    checkBars(name, measures, check)
  }
  return {
    title: text(work && kid(work, 'work-title')),
    movementTitle: text(kid(root, 'movement-title')),
    composer: creators.find((c) => c.type === 'composer')?.text ?? '',
    creators,
    rights: ident ? kids(ident, 'rights').map(text).join('; ') : '',
    parts,
    bars: Math.max(0, ...parts.map((p) => p.bars)),
    check,
  }
}

/** "3", "3+2", "(6)", "(9)3" (a cautionary signature in brackets beside the real one) → beats. */
function numberIn(t: string): number {
  const plain = t.replace(/\([^)]*\)/g, '').trim()
  return (plain || t.replace(/[()]/g, ''))
    .split('+')
    .reduce((s, v) => s + Number(v), 0)
}

/** Within 1/100 of a quarter: odd tuplets don't divide evenly into a file's divisions. */
const close = (a: number, b: number) => Math.abs(a - b) < 0.01

/**
 * Every bar must fill its time signature. A bar's length is the furthest point reached by notes, rests, <backup> and
 * <forward>, in quarters. Short bars are fine where music has them: a pickup, either side of a repeat, an ending or a
 * double bar, a bar marked implicit, and two short bars that make one whole between them. Whole-bar rests count as
 * full. Overfull bars are never fine.
 */
function checkBars(partName: string, measures: Element[], check: ScoreFacts['check']) {
  let divisions = 1
  let beats = 4
  let beatType = 4
  let senza = false
  const bars: { got: number; want: number; rest: boolean; implicit: boolean; edge: boolean; bar: string; senza: boolean }[] = []
  for (const m of measures) {
    let pos = 0
    let max = 0
    let rest = false
    let edge = false
    for (const el of [...m.childNodes].filter((n): n is Element => n.nodeType === 1)) {
      if (el.tagName === 'attributes') {
        const d = kid(el, 'divisions')
        if (d) divisions = Number(text(d))
        const time = kid(el, 'time')
        if (time) {
          senza = !!kid(time, 'senza-misura')
          const b = kids(time, 'beats').map((x) => numberIn(text(x)))
          const t = kids(time, 'beat-type').map((x) => numberIn(text(x)))
          if (b.length && t.length && b.every(Number.isFinite) && t.every(Number.isFinite)) {
            beatType = t[0]!
            beats = b.reduce((s, v, i) => s + (v * beatType) / (t[i] ?? beatType), 0)
          }
        }
      } else if (el.tagName === 'note') {
        // cue notes take time like any other (only grace notes don't)
        if (kid(el, 'grace') || kid(el, 'chord')) continue
        if (kid(el, 'rest')?.getAttribute('measure') === 'yes') rest = true
        pos += Number(text(kid(el, 'duration')) || 0)
        max = Math.max(max, pos)
      } else if (el.tagName === 'backup') {
        pos -= Number(text(kid(el, 'duration')) || 0)
      } else if (el.tagName === 'forward') {
        pos += Number(text(kid(el, 'duration')) || 0)
        max = Math.max(max, pos)
      } else if (el.tagName === 'barline') {
        const style = text(kid(el, 'bar-style'))
        if (kid(el, 'repeat') || kid(el, 'ending') || (style && style !== 'regular' && style !== 'dashed' && style !== 'dotted')) edge = true
      }
    }
    bars.push({
      got: max / divisions,
      want: (beats * 4) / beatType,
      rest,
      implicit: m.getAttribute('implicit') === 'yes',
      edge,
      bar: m.getAttribute('number') ?? '?',
      senza,
    })
  }
  for (const [i, b] of bars.entries()) {
    if (b.senza) continue
    check.total++
    const prev = bars[i - 1]
    const next = bars[i + 1]
    const short = b.got < b.want
    const ok =
      close(b.got, b.want) ||
      (b.rest && b.got <= b.want + 0.01) ||
      (short &&
        (i === 0 ||
          i === bars.length - 1 ||
          b.implicit ||
          b.edge ||
          prev?.edge ||
          (prev && close(prev.got + b.got, b.want)) ||
          (next && close(b.got + next.got, b.want))))
    if (ok) check.addUp++
    else check.off.push({ part: partName, bar: b.bar, index: i + 1, got: b.got, want: b.want })
  }
}
