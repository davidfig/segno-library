/**
 * What may go in the library (decided 2026-12-06):
 *
 * 1. The file's own licence allows redistribution and changes: public domain / CC0, CC BY, CC BY-SA, legacy
 *    MutopiaBSD, or a copyleft licence (CPDL, GPL, GFDL, Free Art). Never NC, ND, performance-restricted or
 *    religious-use-only, and never a file with no stated licence.
 * 2. The music is public domain in both the US and life+70 countries: first published at least 96 years ago, and every
 *    author died at least 71 years ago. The rule moves forward every 1 January.
 * 3. The edition it copies is free too (checked by a person, from `basedOn`).
 */
import type { Person, Version, Work } from './model.ts'

export interface Licence {
  name: string
  url: string
  /** Credit is required. */
  attribution: boolean
  /** Changes must keep the same licence. */
  shareAlike: boolean
  /** The licence text should travel with the file. */
  includeText?: boolean
}

const cc = (code: string, v: string, name: string, shareAlike = false): Licence => ({
  name: `${name} ${v}`,
  url: `https://creativecommons.org/licenses/${code}/${v}/`,
  attribution: true,
  shareAlike,
})

export const LICENCES: Record<string, Licence> = {
  'PD': { name: 'Public domain', url: 'https://creativecommons.org/publicdomain/mark/1.0/', attribution: false, shareAlike: false },
  'CC0-1.0': { name: 'CC0 1.0', url: 'https://creativecommons.org/publicdomain/zero/1.0/', attribution: false, shareAlike: false },
  ...Object.fromEntries(['2.0', '2.5', '3.0', '4.0'].map((v) => [`CC-BY-${v}`, cc('by', v, 'CC BY')])),
  ...Object.fromEntries(['1.0', '2.0', '2.5', '3.0', '4.0'].map((v) => [`CC-BY-SA-${v}`, cc('by-sa', v, 'CC BY-SA', true)])),
  'MutopiaBSD': { name: 'MutopiaBSD', url: 'https://www.mutopiaproject.org/legal.html', attribution: true, shareAlike: false },
  'CPDL': { name: 'CPDL licence', url: 'https://www.cpdl.org/wiki/index.php/ChoralWiki:Copyright', attribution: true, shareAlike: true, includeText: true },
  'GPL-2.0-or-later': { name: 'GPL 2.0 or later', url: 'https://www.gnu.org/licenses/old-licenses/gpl-2.0.html', attribution: true, shareAlike: true, includeText: true },
  'GPL-3.0-or-later': { name: 'GPL 3.0 or later', url: 'https://www.gnu.org/licenses/gpl-3.0.html', attribution: true, shareAlike: true, includeText: true },
  'GFDL-1.3-or-later': { name: 'GFDL 1.3 or later', url: 'https://www.gnu.org/licenses/fdl-1.3.html', attribution: true, shareAlike: true, includeText: true },
  'LAL-1.3': { name: 'Free Art License 1.3', url: 'https://artlibre.org/licence/lal/en/', attribution: true, shareAlike: true },
}

/** Years a work must be published before this year to be public domain in the US: 1930 or earlier in 2026. */
export const US_YEARS = 95
/** Years after an author's death, life+70: died 1955 or earlier in 2026. */
export const LIFE_PLUS = 70

export type PdStatus =
  | { ok: true; basis: string }
  | { ok: false; reason: string }

/** Whether the music (not the file) is public domain in both the US and life+70 countries, in `year`. */
export function publicDomain(work: Work, authors: Person[], year = new Date().getUTCFullYear()): PdStatus {
  const lastDeath = year - LIFE_PLUS - 1 // died this year or earlier
  const lastPublished = year - US_YEARS - 1 // published this year or earlier
  if (!authors.length) return { ok: false, reason: 'no composer recorded' }
  if (work.dedicated) {
    const l = LICENCES[work.dedicated.licence]
    if (!l || !/^(CC0-1\.0|CC-BY-[\d.]+|CC-BY-SA-[\d.]+)$/.test(work.dedicated.licence)) return { ok: false, reason: `the composer's licence ${work.dedicated.licence} isn't one Segno takes for music` }
    return { ok: true, basis: work.dedicated.licence === 'CC0-1.0' ? 'dedicated to the public domain (CC0) by its authors' : `licensed ${l.name} by its authors` }
  }
  for (const p of authors) {
    if (p.died === null) return { ok: false, reason: `${p.display} is alive` }
    if (p.died === undefined) return { ok: false, reason: `${p.display}: death year unknown` }
    if (p.died > lastDeath) return { ok: false, reason: `${p.display} died in ${p.died}, after ${lastDeath}` }
  }
  const latestDeath = Math.max(...authors.map((p) => p.died as number))
  if (work.published !== undefined) {
    if (work.published > lastPublished) return { ok: false, reason: `published ${work.published}, after ${lastPublished}` }
    return { ok: true, basis: `published ${work.published}; authors died by ${latestDeath}` }
  }
  // Publication year unknown. Anything published in an author's lifetime was published by their death; if every
  // author died by the US cut-off, only a posthumous first publication could still be protected in the US, which the
  // reviewer checks against the source edition.
  if (latestDeath <= lastPublished) return { ok: true, basis: `authors died by ${latestDeath}; publication year not recorded` }
  return { ok: false, reason: `publication year unknown and an author died in ${latestDeath}, after ${lastPublished}` }
}

/** Problems with a version's licence, empty when it may be published. */
export function licenceProblems(version: Version, work?: Work): string[] {
  const problems: string[] = []
  // music its composer licensed (CC BY, CC BY-SA): every version carries that licence on, as share-alike requires and
  // so the composer is credited; CC BY music may also go out under CC BY-SA
  const music = work?.dedicated?.licence
  if (music && music !== 'CC0-1.0' && version.licence.id !== music && !(music.startsWith('CC-BY-') && !music.startsWith('CC-BY-SA') && version.licence.id.startsWith('CC-BY-SA-')))
    problems.push(`the music is ${music} from its composer, but this version is ${version.licence.id}`)
  const l = LICENCES[version.licence.id]
  if (!l) problems.push(`licence ${version.licence.id} is not on the accepted list`)
  if (l?.attribution && !version.licence.attribution.trim()) problems.push(`${l.name} needs an attribution line`)
  if (!version.licence.statedAt) problems.push('no link to where the licence is stated')
  return problems
}

/** The credit line shown under a title and at the foot of page 1. */
export function creditLine(version: Version): string {
  const l = LICENCES[version.licence.id]
  return `${version.licence.attribution} · ${l?.name ?? version.licence.id}`
}
