/**
 * The library's records. A work is the music; a version is one file of it (an edition, an arrangement, a
 * transcription, a corrected copy). People are composers, lyricists, editors, arrangers and encoders, with the death
 * year the public-domain rule needs.
 *
 * Stored one record per file: people/<id>.json, works/<id>.json, versions/<id>/version.json (with the score beside it).
 */

/** Opaque IDs: a prefix and 6 base-32 characters. They never change and are never reused. */
export type PersonId = `p-${string}`
export type WorkId = `w-${string}`
export type VersionId = `v-${string}`

export interface Person {
  id: PersonId
  /** Sort name, "Last, First". */
  name: string
  /** As people write it: "Elfrida Andrée". */
  display: string
  aliases?: string[]
  born?: number
  /** Null for someone alive. Undefined when unknown, which fails the public-domain rule until a reviewer fills it in. */
  died?: number | null
  links?: { wikidata?: string; imslp?: string; wikipedia?: string }
}

export interface CatalogueNumber {
  /** BWV, K, D, Hob, Op, … */
  system: string
  /** "1008", "39 No. 3", "III:77". */
  number: string
}

export interface Work {
  id: WorkId
  composers: PersonId[]
  lyricists?: PersonId[]
  /** Canonical title, English where there's one. */
  title: string
  /** Other languages and common names. */
  aliases?: string[]
  catalogue?: CatalogueNumber[]
  /** "D minor". */
  key?: string
  /** Year composed (or the first year of a range). */
  composed?: number
  /** Year first published. The US half of the public-domain rule needs it. */
  published?: number
  /** Where the publication year comes from, and anything a reviewer should know (an estimate, a later edition). */
  publishedSource?: { url: string; publisher?: string; note?: string; checked: string }
  /** Instruments it was written for, from INSTRUMENTS. */
  instrumentation: string[]
  ensemble: Ensemble
  movements?: string[] | number
  era?: string
  genre?: string
  links?: { wikidata?: string; imslp?: string; mutopia?: string }
  /**
   * The music itself made free by its authors, not by age: put in the public domain (CC0: new exercises, a living
   * composer's dedication) or licensed by the composer under CC BY or CC BY-SA. Then the age test doesn't apply, and
   * every version must carry the composer's licence (tools/licence.ts). `statedAt` is where the composer said so: a
   * typesetter's licence on a file covers only their own work, never the music.
   */
  dedicated?: { licence: string; statedAt: string }
  /** Set when this work turned out to be the same as another. */
  mergedInto?: WorkId
}

export type Ensemble =
  | 'solo'
  | 'solo-piano'
  | 'duo'
  | 'trio'
  | 'string-quartet'
  | 'quartet'
  | 'quintet'
  | 'ensemble'
  | 'orchestra'
  | 'choir'
  | 'voice-piano'

export type VersionKind = 'edition' | 'arrangement' | 'transcription' | 'simplified' | 'corrected'

export interface Credit {
  person?: PersonId
  /** When the person isn't in people/ (a username, a project). */
  name?: string
  role: 'editor' | 'arranger' | 'transcriber' | 'encoder' | 'engraver' | 'reviewer'
}

export interface Part {
  /** The MusicXML score-part id. */
  id: string
  /** As the file names it. */
  name: string
  /** From INSTRUMENTS, when it maps to one. */
  instrument?: string
  bars: number
}

export type CheckLevel = 'auto' | 'spot-checked' | 'proofread'

export interface Revision {
  rev: number
  /** SHA-256 of score.mxl at this revision. */
  sha256: string
  bytes: number
  date: string
  note: string
}

export interface Version {
  id: VersionId
  work: WorkId
  kind: VersionKind
  /** A version in this library, or a printed edition. */
  basedOn?: { version?: VersionId; edition?: string; year?: number; url?: string }
  credits: Credit[]
  source: {
    /** openscore, mutopia, commons, imslp, contributor */
    site: string
    url: string
    /** The source's own ID for it. */
    id?: string
    /** A permanent link to the exact file (a git commit, an IMSLP file number). */
    pinned?: string
    retrieved: string
  }
  licence: {
    /** SPDX ID, from LICENCES. */
    id: string
    /** Exactly what the credit line says. */
    attribution: string
    /** Where the source states the licence. */
    statedAt: string
  }
  /** How the MusicXML was made. */
  conversion: { method: 'musicxml' | 'musescore-export' | 'glyph-reader' | 'lilypond' | 'ai-from-scan' | 'hand-entered' | 'generated'; tool?: string; date: string }
  parts: Part[]
  bars: number
  pages?: number
  check: {
    level: CheckLevel
    /** "812/825": bars (across all parts) that add up to their time signature. */
    barsAddUp: string
    /** Bars that don't add up, by part, with a note when someone has looked. */
    exceptions?: { part: string; bar: string; note?: string }[]
    by?: string
    date: string
    notes?: string
    /** A reader's verdict on one revision (tools/review.ts): what was looked at, and any problems found. */
    review?: { by: string; date: string; rev: number; verdict: 'pass' | 'issues'; notes: string; issues?: string[] }
  }
  /** Oldest first; the last one is what's served. */
  revisions: Revision[]
  /** The file it was made from, if kept (PDF, .mscx, .ly). In R2 by its hash. */
  original?: { file: string; sha256: string; bytes: number; type: string }
}

/** Instruments, as MusicXML's standard sound IDs, with the names files use for them. */
export const INSTRUMENTS: Record<string, { name: string; aliases: string[] }> = {
  'strings.violin': { name: 'Violin', aliases: ['violin', 'vn', 'vln', 'violino', 'violon', 'violine', 'geige'] },
  'strings.viola': { name: 'Viola', aliases: ['viola', 'va', 'vla', 'alto', 'bratsche'] },
  'strings.cello': { name: 'Cello', aliases: ['cello', 'violoncello', 'vc', 'vlc', 'violoncelle', 'vcl'] },
  'strings.contrabass': {
    name: 'Double bass',
    aliases: ['double bass', 'contrabass', 'kontrabass', 'contrebasse', 'string bass', 'bass', 'cb', 'db', 'contrabbasso'],
  },
  'keyboard.piano': { name: 'Piano', aliases: ['piano', 'pianoforte', 'klavier', 'pf', 'pno'] },
  'wind.flutes.flute': { name: 'Flute', aliases: ['flute', 'fl', 'flauto', 'flöte'] },
  'wind.reed.oboe': { name: 'Oboe', aliases: ['oboe', 'ob', 'hautbois'] },
  'wind.reed.clarinet': { name: 'Clarinet', aliases: ['clarinet', 'cl', 'clarinetto', 'klarinette'] },
  'wind.reed.bassoon': { name: 'Bassoon', aliases: ['bassoon', 'bsn', 'fagotto', 'fagott', 'basson'] },
  'brass.french-horn': { name: 'Horn', aliases: ['horn', 'french horn', 'hn', 'corno', 'cor'] },
  'brass.trumpet': { name: 'Trumpet', aliases: ['trumpet', 'tpt', 'tromba', 'trompete'] },
  'brass.trombone': { name: 'Trombone', aliases: ['trombone', 'tbn', 'posaune'] },
  'voice.soprano': { name: 'Soprano', aliases: ['soprano', 's'] },
  'voice.alto': { name: 'Alto', aliases: ['alto voice', 'contralto'] },
  'voice.tenor': { name: 'Tenor', aliases: ['tenor', 't'] },
  'voice.bass': { name: 'Bass voice', aliases: ['bass voice', 'basso'] },
  'voice.vocals': { name: 'Voice', aliases: ['voice', 'singstimme', 'gesang', 'voix', 'canto'] },
}

/** The instrument a part name means: "Violin 1" → strings.violin, "Vla." → strings.viola. */
export function instrumentFor(partName: string): string | undefined {
  const words = partName
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[.\d]+/g, ' ')
    .replace(/\b(i{1,3}|iv|solo|principal|primo|secondo)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  for (const [id, inst] of Object.entries(INSTRUMENTS)) {
    if (inst.aliases.some((a) => a === words || words.startsWith(`${a} `))) return id
  }
  return undefined
}
