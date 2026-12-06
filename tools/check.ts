/**
 * Check every record before a build:
 *
 *   node tools/check.ts [--quiet]
 *
 * Errors (exit 1): broken records, references to missing people or works, a score whose hash doesn't match its last
 * revision. Held (listed, left out of the catalogue): versions whose licence isn't accepted or whose music isn't yet
 * public domain in both the US and life+70 countries. Notes: bars that don't add up, and the AI review's progress and
 * the problems it found, for a reviewer.
 */
import { existsSync, readFileSync } from 'node:fs'
import { licenceProblems, publicDomain } from './licence.ts'
import { reviewStatus } from './review.ts'
import type { Person, Version } from './model.ts'
import { load, path, sha256, type Library } from './store.ts'

export interface CheckResult {
  errors: string[]
  held: { version: Version; reasons: string[] }[]
  ok: Version[]
}

export function checkLibrary(lib: Library, year = new Date().getUTCFullYear()): CheckResult {
  const errors: string[] = []
  const held: CheckResult['held'] = []
  const ok: Version[] = []
  const idRe = /^[pwv]-[0-9a-hjkmnp-tv-z]{6}$/
  for (const p of lib.people.values()) {
    if (!idRe.test(p.id)) errors.push(`person ${p.id}: bad ID`)
    if (!p.name || !p.display) errors.push(`person ${p.id}: no name`)
  }
  for (const w of lib.works.values()) {
    if (!idRe.test(w.id)) errors.push(`work ${w.id}: bad ID`)
    if (!w.title) errors.push(`work ${w.id}: no title`)
    for (const c of [...w.composers, ...(w.lyricists ?? [])]) if (!lib.people.has(c)) errors.push(`work ${w.id}: unknown person ${c}`)
    if (w.mergedInto && !lib.works.has(w.mergedInto)) errors.push(`work ${w.id}: merged into unknown ${w.mergedInto}`)
  }
  for (const v of lib.versions.values()) {
    const where = `version ${v.id}`
    if (!idRe.test(v.id)) errors.push(`${where}: bad ID`)
    const work = lib.works.get(v.work)
    if (!work) {
      errors.push(`${where}: unknown work ${v.work}`)
      continue
    }
    const last = v.revisions.at(-1)
    const file = path('versions', v.id, 'score.mxl')
    if (!last) errors.push(`${where}: no revisions`)
    else if (!existsSync(file)) errors.push(`${where}: score.mxl missing`)
    else if (sha256(readFileSync(file)) !== last.sha256) errors.push(`${where}: score.mxl doesn't match revision ${last.rev}`)
    if (!v.parts.length) errors.push(`${where}: no parts`)

    const reasons = licenceProblems(v, work)
    const authors = [...work.composers, ...(work.lyricists ?? [])].map((id) => lib.people.get(id)).filter((p): p is Person => !!p)
    // A file that's public domain by age (a scan of an old edition) needs its editors and arrangers long dead too. A
    // file its makers licensed themselves (CC0, CC BY, …) only needs the music to be public domain.
    const editors =
      v.licence.id === 'PD'
        ? v.credits.flatMap((c) => (c.person && c.role !== 'encoder' && c.role !== 'reviewer' ? [lib.people.get(c.person)] : []))
        : []
    const pd = publicDomain(work, [...authors, ...editors.filter((p): p is Person => !!p)], year)
    if (!pd.ok) reasons.push(`not public domain yet: ${pd.reason}`)
    if (work.mergedInto) reasons.push(`work merged into ${work.mergedInto}`)
    if (reasons.length) held.push({ version: v, reasons })
    else ok.push(v)
  }
  return { errors, held, ok }
}

if (import.meta.main) {
  const quiet = process.argv.includes('--quiet')
  const lib = load()
  const { errors, held, ok } = checkLibrary(lib)
  console.log(`${lib.works.size} works, ${lib.versions.size} versions, ${lib.people.size} people`)
  console.log(`${ok.length} ready, ${held.length} held, ${errors.length} errors`)
  if (held.length) {
    console.log('\nHeld (left out of the catalogue):')
    for (const h of held) console.log(`  ${h.version.id} ${lib.works.get(h.version.work)?.title}: ${h.reasons.join('; ')}`)
  }
  if (!quiet) {
    const unclean = ok.filter((v) => v.check.exceptions?.length)
    if (unclean.length) {
      console.log(`\nBars that don't add up (${unclean.length} versions, for review):`)
      for (const v of unclean) console.log(`  ${v.id} ${lib.works.get(v.work)?.title}: ${v.check.barsAddUp}`)
    }
    const { unreviewed, issues } = reviewStatus(lib)
    console.log(`\nAI review (tools/review.ts): ${lib.versions.size - unreviewed.length}/${lib.versions.size} versions reviewed at their current revision`)
    for (const v of issues) console.log(`  issues: ${v.id} ${lib.works.get(v.work)?.title}: ${v.check.review!.issues!.join('; ')}`)
  }
  if (errors.length) {
    console.log('\nErrors:')
    for (const e of errors) console.log(`  ${e}`)
    process.exit(1)
  }
}
