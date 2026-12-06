# Segno public library

Public-domain sheet music for [Segno](https://segno.band), as MusicXML: anyone can search it and add pieces to their
own library from inside Segno. Published at **https://library.segno.band**.

A **work** is the music (Dvořák, String Quartet No. 12, Op. 96). A **version** is one file of it: an edition, an
arrangement, a transcription, or a corrected copy. A work can have many versions, and every version records where it
came from, its licence, who made it, and how it was checked.

## What goes in

A version is accepted only if:

1. **Its own licence allows copying and changes:** public domain, CC0, CC BY, CC BY-SA, MutopiaBSD, or a copyleft
   licence (CPDL, GPL, GFDL, Free Art License). Never NC, ND, performance-restricted, religious-use-only, or a file
   with no stated licence. The list is `LICENCES` in [`tools/licence.ts`](tools/licence.ts).
2. **The music is public domain in both the US and life+70 countries:** first published at least 96 years ago (1930
   or earlier, in 2026), and every composer and lyricist died at least 71 years ago (1955 or earlier, in 2026). The
   rule moves forward every 1 January. A version whose work has no publication year passes only if every author died
   by the US cut-off; otherwise it's held until someone records the year. A new work its composer dedicated to the
   public domain (CC0) or licensed under CC BY or CC BY-SA (`dedicated` on the work) passes without the age test, if
   the composer granted it, not only the file's typesetter. Every version then carries the composer's licence (CC BY
   music may go out under CC BY-SA), so the composer is always credited.
3. **The edition it copies is free too.** A copy of a modern urtext (Henle, Bärenreiter) isn't, even when the composer
   died centuries ago. `basedOn` names the edition.

Every credit a licence asks for is shown in Segno: under the title in the library and at the foot of every page.

## Layout

```
people/p-xxxxxx.json             composers, lyricists, editors (with death years, for rule 2)
works/w-xxxxxx.json              works
versions/v-xxxxxx/version.json   a version: source, licence, credits, parts, checks, revisions
versions/v-xxxxxx/score.mxl      its MusicXML (latest revision)
sources/<book>/<book>.ly         books transcribed here from public-domain scans, in LilyPond
tools/                           import, check, build (tools/ly/: the LilyPond event exporter)
site/index.html                  the page at library.segno.band
```

IDs are a letter, a dash and 6 base-32 characters. They never change and are never reused. Record types are in
[`tools/model.ts`](tools/model.ts).

A fix that makes a file match its source better is a new **revision** of the same version. A change that departs from
the source (fingerings, bowings, a simplified passage, a transposition) is a new **version** based on the old one.

## Commands

```bash
pnpm install
pnpm import:openscore          # import OpenScore String Quartets (CC0), pinned to the latest commit
node tools/exercises.ts        # write Segno's own practice exercises (CC0) into the library
pnpm import:lilypond [key]     # import the LilyPond books (Mutopia, sources/); needs LilyPond (brew install lilypond)
node tools/lilypond.ts x.ly [out.musicxml]   # convert one LilyPond file and check it note for note
pnpm check                     # check every record; lists held versions and bars that don't add up
node tools/review.ts packet <version> [--source x.pdf --pages 3-10]   # get a score ready for the AI review
node tools/review.ts record <version> pass|issues "<notes>" [--issue "…"]   # record the verdict
pnpm build                     # check, then write dist/: catalogue.json, catalogue.meta.json, files/<sha256>.mxl
pnpm dev                       # build and serve dist/ on http://localhost:5250
pnpm deploy                    # build and publish to library.segno.band (Cloudflare)
```

To try a local build in Segno, run in Segno's browser console:
`localStorage.setItem('segno.libraryUrl', 'http://localhost:5250')`, then reload (remove it to go back).

## LilyPond → MusicXML

LilyPond reads the file itself (so `\transpose`, `\relative`, variables and repeats come out as LilyPond means
them); [`tools/ly/segno-events.ly`](tools/ly/segno-events.ly) writes every event it hears, and
[`tools/lilypond.ts`](tools/lilypond.ts) turns those into MusicXML, one numbered section per `\score`. The result is
then read back and compared with LilyPond's events note for note (pitch, onset, length); an import stops on any
difference. It handles one staff with one voice (studies, solos, parts), with chords, ties, slurs, tuplets, grace
notes, repeats and endings, dynamics and hairpins, articulations, fingerings, text and tempo marks.

## Checks

- **Bar lengths:** every bar must add up to its time signature. Short bars are fine at a pickup, beside a repeat, an
  ending or a double bar, and in pairs that make one whole bar; overfull bars never are. Bars that fail are listed in
  `check.exceptions` for a reviewer.
- **AI review:** a reader (a Claude session) looks over every imported score the way a musician would, because the
  machine checks only catch what can be counted. `tools/review.ts packet` engraves the score with Verovio, as Segno
  shows it, next to the source's pages where there are any, and lists what to look at first: notes outside the
  instrument's range, unusual spellings, big leaps, ties between different notes, empty bars, key, time and clef
  changes, and the title and composer as the file has them. The reader compares the pages and records `pass` or
  `issues` (with each problem and where it is) in `check.review`, for that revision only: a new revision needs a new
  review. Problems are fixed in the source or the importer, never excused in the review. `pnpm check` shows how many
  versions are reviewed and lists any issues. The first reviews found that the exercises drew no accidentals.
- **Check levels:** `auto` (machine checks only), `spot-checked` (someone compared some systems with the source),
  `proofread` (every bar). Segno shows the level.

## Sources

| Source | Status |
|---|---|
| [OpenScore String Quartets](https://github.com/OpenScore/StringQuartets) (CC0) | Imported: 196 scores with MusicXML in the repo, 195 published. Amy Beach's Op. 89 is held: first published in 1994, so it's under US copyright. One score has no .mxl yet. |
| Segno exercises (CC0, [`tools/exercises.ts`](tools/exercises.ts)) | 4 for B♭ trumpet: Long Tones, Lip Slurs, Major Scales, Tonguing. Written pitch, valve fingerings above the first notes. |
| [OpenScore Lieder](https://github.com/OpenScore/Lieder) (CC0) | Next for singers. |
| [Mutopia](https://www.mutopiaproject.org/) (PD, CC BY, CC BY-SA) | Arban, *Method for the Cornet: First Studies* (50 studies, PD). More books are a line each in `BOOKS` in [`tools/import-lilypond.ts`](tools/import-lilypond.ts). |
| Transcribed here from scans (CC0, `sources/`) | Clarke, *Technical Studies for the Cornet* (1912, from the [Sibley Music Library scan](https://hdl.handle.net/1802/28663)): First Study and Etude I (Nos. 1–26) of 200 so far. |
| Born-digital PDFs from IMSLP and Wikimedia Commons | Planned, by hand, through Segno's PDF reader. No automated downloading from IMSLP. |

## Contributing

Open a pull request that adds a version folder, or an issue with the files attached. A person reviews every
contribution before it goes in.

## Licence

The catalogue, the records and the tools are [CC0](https://creativecommons.org/publicdomain/zero/1.0/). Each score
carries its own licence, recorded in its `version.json`.
