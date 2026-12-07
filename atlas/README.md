# xrpl-creator-capsule: how it works

Mapped at 2026-12-07 from commit 4bc5197 by Atlas 1.28.0.

## What this is

12 parts, mostly TypeScript (184 files), Rust (4), CSS (3), JavaScript (2), Astro (1), HTML (1) and shell (1). Work enters through 4 doors; the busiest is CI, which reaches 8 parts. It deploys a site to GitHub Pages. People install the capsule-desktop desktop app.

## What changed since 2026-12-05 (e28a310)

- CI now also runs packages/core/src/fuzz.property.test.ts.
- OpenSSF Scorecard (.github/workflows/scorecard.yml) is a new door. It starts on a `branch_protection_rule` event; on a schedule (`19 18 * * 3`), Wednesday at 18:19 UTC; or by hand. It runs no file this map can see.
- app/ is now read by CONTRIBUTING.md.
- 5 files added and 22 changed content, across 7 parts.

## What comes in

1. **CI.** On a pull request; on a push touching 14 paths; when a release is published; or by hand. Runs app/scripts/bundle-bridge.mjs, verify.sh, app/bridge-worker-access.test.ts and 112 more; builds app/src-tauri/src/main.rs, packages/cli/src/, packages/core/src/ and 33 more; checks app/bridge-worker-commands.ts, app/bridge-worker.ts, app/src-tauri/src/lib.rs and 5 more.
2. **Deploy site to GitHub Pages.** On a push to main touching 2 paths; or by hand. Runs site/astro.config.mjs and site/src/.
3. **OpenSSF Scorecard.** On a `branch_protection_rule` event; on a schedule (`19 18 * * 3`), Wednesday at 18:19 UTC; or by hand. Runs no file this map can see.
4. **capsule-desktop** (the desktop app people install). Runs app/src-tauri/src/main.rs.

## What happens through CI

1. The workflow runs 65 files in app, verify.sh in the repository root, 4 files in artifacts, 22 files in cli, 9 files in core, and 14 files in 3 more parts; it checks app/bridge-worker-commands.ts, app/bridge-worker.ts and app/src-tauri/src/lib.rs in app and artifacts/ in artifacts.
2. It writes to app/src-tauri/gen/schemas/.
3. It also writes to app/src-tauri/resources/, which is not tracked.
4. It uploads coverage to Codecov.
5. It builds app/src-tauri/src/main.rs, packages/cli/src/, packages/core/src/, packages/storage/src/, packages/xaman/src/ and packages/xrpl/src/ into MSI and NSIS installers and uploads them to the release, on a release event.

## Who reads the results

- **app/src-tauri/gen/schemas/** has no reader in this repository.

## The other doors

**Deploy site to GitHub Pages** runs site/astro.config.mjs and site/src/, and deploys the site.

**OpenSSF Scorecard** runs no file this map can see and uploads a SARIF report to code scanning.

**capsule-desktop** (the desktop app people install) runs app/src-tauri/src/main.rs.

## What breaks what

- **core** is imported by 4 parts (app, cli, xaman, xrpl), and by 1 more only from tests; it sits on the path of 1 door.
- **storage** is imported by 3 parts (app, cli, xrpl) and sits on the path of 1 door.
- **xrpl** is imported by 3 parts (app, artifacts, cli) and sits on the path of 1 door.
- **xaman** is imported by 1 part (cli) and sits on the path of 1 door.
- **app** is imported by no other part and sits on the path of 2 doors.
- **cli** is imported only from tests, by 1 part (artifacts), and sits on the path of 1 door.

## What tends to change together

No two source files changed together often enough to name.

Window: 180 days; a pair counts from 3 shared commits, since 0 source files reach 10 revisions; the floor rises to 10 when 25 do.

## What no test touches

Every code part is imported by at least one test.

## Written but never read

- **app/src-tauri/gen/schemas/** is written by app/src-tauri/build.rs (a build script) and read by nothing else in this repository.

## Helpers that look duplicated

No two parts export a helper that looks alike.

## Generated, never hand-edited

- **app/src-tauri/gen/schemas/** is written by app/src-tauri/build.rs (a build script).

## Hand-authored

People write .github/, artifacts/, docs/, the repository root and site/. The data in fixtures/ is written by no code this map names; 6 writes with paths built at run time may land here.

## Where to start

.github/workflows/ci.yml → packages/cli/src/index.ts → packages/cli/src/commands/resolve.ts → packages/core/src/access-grant-validate.ts → packages/core/src/validate.ts → packages/core/src/ajv-formats-interop.ts

Read those in order to follow one pull request end to end.

## What this map cannot see

- 4 imports could not be resolved: `app/bridge-worker-commands.ts` imports `xrpl`, which is not declared; `app/bridge-worker-mint-persist.test.ts` imports `xrpl`, which is not declared; `app/bridge-worker-verify-release.test.ts` imports `xrpl`, which is not declared; and 1 more.
- 6 writes and 15 reads use paths built at run time and are not named here.
- 1 write goes to places this repository does not track, so it is not listed as generated.
- 23 writes and 37 reads go to a path their caller passes, not to this repository.
- 1 command is built at run time and not followed, and it is in tests.
- Statistics confidence is low: fewer than 25 source files reach 10 revisions in the window.

Regenerate with `npx --yes @dogfood-lab/atlas map`.
