# segno-library

Segno's public-domain music library: the records (people, works, versions), the scores, and the tools that import,
check and publish them to library.segno.band (Cloudflare Workers static assets, `wrangler.jsonc`). See README.md for
the acceptance rules and layout. Segno itself (`../segno`) reads `catalogue.json` in `src/library/public-library.ts`;
the catalogue `FORMAT` must match there.

- Tools run with Node's own TypeScript (`node tools/x.ts`): erasable syntax only, `.ts` in import paths.
- `pnpm typecheck` and `pnpm check` before finishing any change. `pnpm build` must succeed.
- Never edit a score file in place without adding a revision; never reuse or change an ID.
- No automated downloading from IMSLP. LilyPond books need `lilypond` on the path (`brew install lilypond`).
- Deploy (`pnpm deploy`) after every change that passes the checks: David is the only one looking, so don't ask first.
- Every imported or changed score gets an AI review (`node tools/review.ts packet <version>`, read every page, then
  `record`): see README "Checks". Fix what it finds in the source or importer (a new revision), then review again.
