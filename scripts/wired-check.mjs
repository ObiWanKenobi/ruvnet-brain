#!/usr/bin/env node
/**
 * wired-check.mjs — refuses to let a module ship with zero callers.
 *
 * THE FAILURE THIS EXISTS TO END. On 2026-07-22 this project shipped built-tested-unwired code
 * SEVEN times in a single session: capability-registry, capability-audit, lesson-gate, anticipate,
 * advocacy-outcomes, lesson-promote, continuation-gate. Each was found by a human running grep.
 * Every one passed its own tests, because a unit test imports the module directly — the one caller
 * whose existence is guaranteed by its own file.
 *
 * (Those names are deliberately NOT written here as `<name>.mjs`. The first version of this header
 * listed them in invocation form, and the gate's own memorial then matched as a caller for every
 * module it eulogised. A gate must not be able to wire its own dead.)
 *
 * The owner's principle, P7: "Built is not shipped; shipped is not wired. A feature exists only
 * when a real caller invokes it on a real user path."
 *
 *   node scripts/wired-check.mjs            report
 *   node scripts/wired-check.mjs --check    exit 1 if any shippable module has no caller
 *
 * ── WHAT CHANGED, 2026-07-22 (ADR-037 / DDD-0010) ────────────────────────────────────────────
 * v1 of this gate reported 62/62 wired, exit 0, and had never failed. That was not health, it was
 * silence. Adversarial review (GPT-5.6-Sol, Fable 5) found three defects, all measured:
 *
 *   1. THE PREDICATE. v1 matched any MENTION of the basename anywhere in a file. A comment counted.
 *      A substring counted — `prove` matched "proven"; `version` matched a `"version"` JSON key.
 *      DDD-0010's own glossary said a Caller is "explicitly NOT any mention of the module's name",
 *      and the implementation was exactly that. The model disclaimed the code and nobody diffed it.
 *      Now: a caller must reference the module in INVOCATION SHAPE — inside a quoted string (import,
 *      require, npm script, workflow `run:`) or after node/bash/sh. Prose no longer wires anything.
 *
 *   2. THE INVENTORY. v1 read `scripts/*.mjs` only — 40 of 129 first-party executables were
 *      invisible, never audited, never printed, never counted. Among them
 *      `plugin/scripts/anticipate.sh`: one of the seven failures above, which v1 could never have
 *      caught. An invisible module is worse than an unwired one, because nothing reports it.
 *
 *   3. THE SEARCH SET. `kb/` was scanned for callers — ~3MB of JSON corpora INDEXING 68 OTHER
 *      REPOSITORIES, so a foreign repo's filenames counted as callers here. Removed. Also added:
 *      `.github/` + `--include=*.yml` (all 5 workflows are YAML; adding the directory without the
 *      glob, as ADR-037 draft 1 proposed, would have matched exactly nothing) and root package.json,
 *      where npm-script callers actually live.
 *
 * Also fixed: the test exclusion filtered `/tests/` PATHS, so `scripts/console-engine.test.mjs`
 * counted as a caller — violating this file's own rule in-tree. Now excluded by NAME, anywhere.
 *
 * WHAT COUNTS AS A CALLER: an invocation-shaped reference from non-test, non-self source. A test is
 * explicitly NOT a caller — that exclusion is the entire point, because every one of the seven had
 * passing tests.
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { loadLessons, TRIGGERS, STATUS } from './lesson-store.mjs';

const REPO = path.resolve(import.meta.dirname, '..');
const argv = process.argv.slice(2);

/**
 * Modules that are legitimately standalone: a human or an out-of-repo scheduler runs them, so a call
 * site would be wrong to demand.
 *
 * An array, not an object literal, so a duplicate name is DETECTABLE. v1 used an object and had
 * `memory-doctor` twice (lines 50 and 64) — last-wins discarded one silently.
 *
 * HONEST LIMIT (ADR-037 §3): a reason here is PROSE, and prose is not verification. v1's four
 * "invoked from the workflow" reasons were all written in the same commit as the gate, by an author
 * who never ran the check — three of them were simply false. No schema detects that. The two real
 * mitigations are (a) needing far fewer entries now the predicate is correct, and (b) PRINTING
 * every entry on every run, below, so they cannot rot unseen.
 */
const STANDALONE = [
  ['lesson-seed', 'one-shot seeding, run deliberately by a human'],
  ['lesson-ratify', 'the human control surface — a CLI is its entire purpose'],
  ['memory-doctor', 'diagnostic CLI'],
  ['token-report', 'diagnostic CLI'],
  ['agentdb-fleet-doctor', 'diagnostic CLI run by hand when a fleet looks wrong'],
  ['ingest-meeting', 'one-shot ingestion, run by hand'],
  ['fix-metaharness-memretrieve', 'one-shot historical repair; kept for the record'],
  ['gen-console-images', 'build-time asset generation, run by hand'],
  ['adr-backfill', 'one-shot backfill by a human; its result is enforced by adr-format.test.mjs'],
  ['release', 'the ship path, run by a human'],
  // Run by the launchd nightly, which lives OUTSIDE this repo — so no in-repo caller can exist.
  // This is the one category the scanner genuinely cannot reach, and saying so is the honest form.
  ['self-update', 'launchd nightly (out-of-repo scheduler)'],
  ['count-chunks', 'human-run CLI — recount + restamp chunk surfaces (--check for drift); no scheduler'],
  ['brain-stamp', 'invoked by self-update.mjs:249, the nightly launchd driver (com.ruvnet.brain-nightly)'],
  ['lesson-promote', 'human-run CLI — promotion is manual (--apply); no scheduler yet (automation is ADR-029 #4, open)'],
  ['behavioral-l1-l4', 'behavioural harness invoked by its own test file — not a product path'],

  // ADDED 2026-07-23 (P7 sweep, ADR-037 honesty bar — each reason verified against reality below,
  // not written blind. See PROGRESS.md / the wiring report for the per-item evidence.)
  //
  // launchd nightly (out-of-repo scheduler) — confirmed LIVE via `launchctl list` + the installed
  // plist's own ProgramArguments on 2026-07-23, not assumed from the header comment alone:
  ['clear-claude-tmp', 'launchd, every 3h (out-of-repo scheduler) — confirmed live: '
    + 'com.stuartkerr.clear-claude-tmp.plist is loaded and its ProgramArguments invoke this exact file'],
  ['nightly-gists', 'launchd nightly 21:47 (out-of-repo scheduler) — confirmed live: '
    + 'com.ruvnet.brain-gists.plist is loaded and its ProgramArguments invoke this exact file'],
  ['nightly-wrapper', 'launchd nightly 03:15 (out-of-repo scheduler) — confirmed live: '
    + 'com.ruvnet.brain-nightly.plist is loaded and its ProgramArguments invoke this exact file'],
  ['routing-flywheel', 'launchd nightly 04:45 --dry-run (out-of-repo scheduler) — confirmed live: '
    + 'com.ruvnet.routing-flywheel.plist is loaded and its ProgramArguments invoke this exact file'],
  ['install-npx-witness', 'one-shot idempotent installer for the com.ruvnet.npx-witness launchd job, '
    + 'run by hand once — confirmed live: the installed plist\'s ProgramArguments match exactly what '
    + 'this script writes. The recurring job body is scripts/npx-witness.sh, wired separately'],

  // human-run KB-build/grading harnesses — documented as a unit in CONTRIBUTING.md §5 ("the test/
  // grading scripts") and exercised by hand per PROGRESS.md session logs (`--name X --variant Y`).
  // Each needs an external `../ruvnet-repos/<name>` clone and/or a paid multi-vendor LLM call
  // (OPENROUTER_API_KEY) to grade a KB variant — deliberately outside gate.sh's fast/free/local
  // pipeline (gate.sh only runs prove.mjs, which needs neither):
  ['brain-capability-check', 'human-run KB grading harness (CONTRIBUTING.md §5); '
    + 'grades a built variant against kb/capability.*.json by hand before shipping'],
  ['brain-grade-groundtruth', 'human-run KB grading harness (CONTRIBUTING.md §5); needs an external '
    + '../ruvnet-repos/<name> clone + paid multi-vendor LLM grading, run by hand per repo'],
  ['build-l2', 'human-run KB synthesis harness (CONTRIBUTING.md §5); synthesizes + grades L2 prose '
    + 'via a paid multi-vendor LLM panel, run by hand per repo/variant'],
  ['build-primer', 'human-run KB synthesis harness, the same proven shape as build-l2 (its own header): '
    + 'per-repo top-down primer over the 6 comprehension archetypes, paid-LLM synthesis, run by hand per '
    + 'repo. Surfaced here 2026-07-23 when the comment-strip stopped counting its usage-example mentions '
    + 'as callers — it never had a code caller, it is invoked by a person.'],
  ['gen-images', 'human-run explainer-image generator (OpenAI gpt-image-1, dall-e-3 fallback), run by '
    + 'hand when the explainer art needs regenerating — a paid one-shot build tool with no code caller, '
    + 'same class as the KB synthesis harnesses above. Surfaced by the 2026-07-23 comment-strip.'],

  // diagnostic CLIs run by hand — same shape as memory-doctor/token-report/agentdb-fleet-doctor above:
  ['calibrate-router', 'measurement harness run by hand to calibrate router tiers on real runs; '
    + 'billing-safety wrapped (strips API keys so it can only bill the subscription)'],
  ['proactivity-metrics', 'ADR-041 recall + false-alarm harness. Its own CLI prints the two metrics, and '
    + 'tests/integration/proactivity-ground-truth + tests/mutation/proactivity-detector-mutation exercise '
    + 'it — a test is not a caller, so it registers here like calibrate-router. It spawns the REAL '
    + 'capability-registry.mjs against a ground-truth scratch machine to measure detector-recall and '
    + 'false-alarm IN-FENCE (the two ADR-028 metrics that do not need the deploy gate).'],
  ['correction-detect-measure', 'the measurement harness ADR-033 §2 requires, run by hand (its own '
    + '`invokedDirectly` CLI). It walks the real transcript corpus to score correction-detect on a '
    + 'held-out split. It was previously reported "wired" by three mentions that are ALL prose — two '
    + 'header comments in correction-detect{,-embed}.mjs and this file\'s own HELD string — the exact '
    + '"a gate must not wire its own dead" hole an independent regrade found; the comment-strip closes '
    + 'the comment half, and this entry is the honest classification for a hand-run harness.'],
  ['correction-detect-embed', 'ADR-033 NEGATIVE-RESULT reference, run by hand. Built 2026-07-23 to '
    + 'test whether an embedding k-NN (the same local Xenova/all-MiniLM-L6-v2 path the KB uses) clears '
    + 'the lesson-extraction floor where the regex cannot. It does NOT: measured WORSE precision than '
    + 'the regex (25% vs 50-100%) at comparable recall on the same held-out split, because MiniLM '
    + 'separates by topic, not by the pragmatic "is this correcting the agent" property. Kept, wired to '
    + 'nothing on purpose, so the negative is reproducible and not re-litigated — NOT a path to wire in.'],
  ['check-indexation', 'diagnostic CLI run by hand; explicitly "always exit 0, not a gate" per its '
    + 'own header — live Bing/Google scraping to eyeball real-world SEO status, not CI-appropriate'],
  ['check-legibility', 'manual pre-ship check run by hand against a LOCAL dev server the developer '
    + 'starts themselves (--url http://127.0.0.1:.../page.html, via Playwright) — needs a live '
    + 'rendered page, not a static diff, so it is a dev-loop tool like gen-console-images.mjs, not a '
    + 'CI step'],
  ['dev-plugin-link', 'developer convenience CLI — its own header: "Users never run it." Hot-links '
    + 'the cached plugin install to the working tree so hook edits apply without a CC restart'],

  // ADR-0026 Meta LLM Proxy passthrough trial — both are human-run by design (one launches a proxied
  // session interactively via `exec claude "$@"`, the other is the trial's safety-net uninstaller):
  ['claude-proxied', 'ADR-0026 proxy trial: human-run launcher for one proxied Claude Code session '
    + '(exec claude "$@") — interactive by design, never invoked programmatically'],
  ['proxy-revert', 'ADR-0026 proxy trial: human-run safety-net uninstaller, run by hand to fully '
    + 'revert the trial'],

  // lesson-capture CLI — same shape as lesson-seed/lesson-ratify above: a human runs this with
  // --task/--tried/--worked/--critique flags. docs/ARCHITECTURE-MAP.md documents the pipeline as
  // "record-lesson.mjs -> lesson-store.mjs -> lesson-ratify.mjs (a human, never the model)":
  ['record-lesson', 'human-run structured lesson-capture CLI (--task/--tried/--worked/--critique); '
    + 'never invoked by the model itself, by design'],

  // one-shot, and its job is done: issue #4 closed 2026-07-10 (confirmed live via `gh issue view 4`).
  // Per the file's own header its 07:17 launchd trigger removed itself after firing, so no plist
  // remains to find. Kept for the historical record, same precedent as fix-metaharness-memretrieve
  // above — NOT re-wired, because there is nothing left for it to verify:
  ['verify-nightly-close-issue4', 'one-shot, job complete: issue #4 closed 2026-07-10 (confirmed '
    + 'live); its own launchd trigger self-removed after firing. Kept for the record — deletion is '
    + 'also reasonable and is flagged as a candidate in the wiring report, Stuart\'s call'],

  // Gates that ship deliberately INERT in hooks.json (SECURITY.md documents this exact class:
  // "ship as inert files with every install; they only ever run if something else explicitly wires
  // them into a settings.json") — an in-repo caller is structurally the wrong thing to demand for a
  // gate the INSTALLING USER activates in their own, out-of-repo settings.json:
  ['ground-before-write', 'PreToolUse (Write|Edit|MultiEdit) gate — confirmed LIVE 2026-07-23 wired '
    + 'into Stuart\'s own global ~/.claude/settings.json (ADR-0012), not this repo\'s files. '
    + 'SECURITY.md documents it as shipping inert in hooks.json by design'],
  ['grounding-stamp', 'PostToolUse hook on search_ruvnet — the OTHER half of ground-before-write: it '
    + 'stamps which rUv products a query grounded, read later by the write-path gate. SECURITY.md §"four '
    + 'more scripts" names it explicitly as shipping INERT with every install, run only when a user\'s '
    + 'settings.json wires it (this repo\'s .claude/settings.json does). Same ships-inert class as '
    + 'ground-before-write above; surfaced here 2026-07-23 when the comment-strip stopped a prose mention '
    + 'from standing in for a caller.'],
  ['kling-preflight', 'PreToolUse (Bash) gate — ships inert by design, same SECURITY.md class as '
    + 'ground-before-write. Per ADR-0014 ownership moved to the Kling skill (confirmed live: a copy '
    + 'ships at ~/.claude/skills/klingai/scripts/kling-preflight.sh); NOT currently wired into any '
    + 'settings.json there either — honestly dormant until a user opts in, not a silent gap'],
];
// REMOVED 2026-07-22, each verified before removal:
//   check-legibility / check-indexation / status-honesty — claimed "invoked from the workflow";
//     nothing in .github/ invokes them. The claim was false, so they are now audited for real.
//   claims-verify — the claim was TRUE (.github/workflows/ci.yml:56 runs `npm run claims:verify`).
//     It needs no entry now that package.json and *.yml are searched. Draft 1 of ADR-037 called this
//     one false too; it had grepped `claims-verify` while the npm script is `claims:verify`.
//   doc-currency, sync-version, build-bundle, health-repair, capability-audit, wired-check —
//     all have real invokers the corrected scanner now finds on its own.

/**
 * DELIBERATELY HELD — built, correct to keep, knowingly NOT wired, each with the bar it must clear.
 * A separate category from STANDALONE on purpose: filing held work under "standalone" would be a
 * small lie that hides a real gap. Held work is VISIBLE work.
 */
const HELD = {
  'correction-detect': 'N3 lesson extraction. Re-measured 2026-07-23 on a reproducible held-out split '
    + 'of 1,328 real transcripts (scripts/correction-detect-measure.mjs): 5 real detector bugs fixed, '
    + 'corpus detections 2->8, ~50-100% precision at n=4 on the holdout. TWO measured findings now bound '
    + 'this, and both point the same way. (1) The >=100-DETECTION floor is UNREACHABLE ON THIS CORPUS: '
    + 'hand-labeling all 271 loose-net candidates across the full 1,328 transcripts against ADR-033\'s '
    + 'four-signal definition found only ~37-43 genuine corrections TOTAL — a third of the floor. The '
    + 'floor is a fact about the data, not the regex. (2) The embedding classifier that this note used '
    + 'to name as the way out was BUILT and MEASURED (scripts/correction-detect-embed.mjs, STANDALONE): '
    + 'it is WORSE than the regex (25% vs 50-100% precision, comparable recall) and less legible, because '
    + 'MiniLM separates by topic not by pragmatics. No primitive clears >=100 here. The honest floor '
    + '(owner decision, ADR-033) is ">=90% precision at whatever N the corpus supports, accumulating as '
    + 'it grows" — under which this STILL stays HELD, precision at the available N being unproven. '
    + 'CORPUS WIDENED 2026-07-24 (the lever nobody had pulled): the note above said the floor is a fact '
    + 'about THE DATA — true, and it was measured on ONE project. Re-run across 8 further transcript '
    + 'corpora (--corpus-dir): 2,728 files / 2,641 candidates / 11 detections, for a combined 4,083 '
    + 'files / 4,023 candidates / 19 detections. Detections went 8 -> 19 with ZERO detector changes, so '
    + 'the binding constraint was corpus size, not the regex. TWO findings. (1) IT GENERALISES: it fires '
    + 'in a salon website, an insurance-appeal tool and a health platform — non-software domains it was '
    + 'never tuned on — at a comparable low rate. Not 0 (which would mean overfit to this repo\'s '
    + 'dialect) and not a flood (false positives). That was the open question about the second-person '
    + 'rule and it now has an answer. (2) THE FLOOR IS REACHABLE, JUST FAR: at ~19 per 4,083 transcripts, '
    + '>=100 needs on the order of 21,000 transcripts. That is a schedule, not a wall — the earlier '
    + '"unreachable" was true of one project and false of the machine. '
    + 'PRECISION MEASURED AT n=19 (2026-07-24), by THREE independent raters labelling BLIND — they were '
    + 'given the utterances with the detector verdict stripped, and the author did not label, being '
    + 'unblinded by construction. Majority vote. HOLDOUT (the only unbiased half): n=9, 7 TRUE / 2 FALSE, '
    + 'ZERO borderline, so strict and lenient agree exactly: PRECISION 77.8%. Combined n=19: 68.4% strict '
    + '/ 84.2% lenient. Rater agreement 73.7-84.2% pairwise, 13/19 unanimous. THIS REPLACES the old '
    + '"~50-100% at n=4" — a range so wide it asserted nothing. The wider corpus did not just grow N, it '
    + 'REVEALED THE DETECTOR IS WEAKER than the small sample implied, which is precisely why n=4 was never '
    + 'shippable. 77.8% is BELOW the >=90% floor, so this stays HELD — now for a measured reason instead '
    + 'of an unproven one. THE RESIDUAL FALSE-POSITIVE CLASS IS NAMED AND SINGULAR: both holdout misses '
    + '(and every tune borderline) are REPROACH PHRASED AS A QUESTION — "you keep doing X, why?" — real '
    + 'dissatisfaction about a real pattern, carrying no explicit forward rule. Signal 3 binds a quantifier '
    + 'to the second person and these satisfy it ("you keep"), yet a human reads them as complaint, not '
    + 'instruction. That is the next thing to fix, and it is one class, not a long tail.',
  'lesson-lifecycle': 'retirement + generalization for extracted lessons. Depends on '
    + 'correction-detect; wiring it alone would retire hand-written lessons on evidence that does '
    + 'not exist yet.',
  'capability-audit': 'THE L3 GAP, and now visible instead of falsely green. The offensive half of '
    + 'retrieval — it answers "what capability is installed and dormant?" — but nothing calls it: verified '
    + '2026-07-23 that its only non-comment mention is its own invokedDirectly guard (self). It was '
    + 'reported "wired" purely by JSDoc mentions in capability-registry.mjs until the comment-strip; '
    + 'ADR-028 and 4.0-READINESS §4 both name this the single largest 4.0 gap. HELD because the fix is a '
    + 'real decision — one in-session consumer that speaks unprompted, with a one-action permanent silence '
    + '— not a line of wiring.',
  'issue-fix': 'the GitHub-issue AUTO-FIXER, built but intentionally NOT wired. Verified 2026-07-23: '
    + 'issue-watch.yml runs only issue-watch.mjs (which LISTS issues), and issue-watch.mjs spawns only '
    + 'gh/sleep — never this. Its own yml comment says why it is gated: it "spawns a headless Claude and '
    + 'costs money + needs credentials". Wiring it is a cost-and-consent decision the owner makes, not a '
    + 'gap to silently close.',
};

/** Where first-party executables live. v1 knew only the first line of this table. */
const INVENTORY_ROOTS = [
  { dir: 'scripts', exts: ['.mjs', '.sh'], recurse: true },
  { dir: 'plugin/scripts', exts: ['.mjs', '.sh'], recurse: true },
  { dir: 'bin', exts: ['.mjs'], recurse: false },
  { dir: 'console', exts: ['.js'], recurse: false },
];

/**
 * Where callers live. NOT kb/ — it indexes 68 other repos and their filenames are not our callers.
 *
 * `.claude/` earns its place the hard way: the first run of the corrected gate reported
 * `version-bump-gate.sh` unwired, and it is invoked from `.claude/settings.json`. Per ADR-037 §3, an
 * invoker outside the roots proves the ROOTS are incomplete — the fix is to add the root, never to
 * write an exemption. That rule caught its own author within a minute of the gate first running.
 */
const CALLER_ROOTS = ['scripts', 'plugin', 'console', 'bin', '.github', '.claude', 'package.json'];
const CALLER_EXTS = new Set(['.mjs', '.js', '.sh', '.json', '.html', '.yml', '.yaml']);

const isTestFile = (f) => /\.(test|spec)\.(mjs|js)$/.test(path.basename(f))
  || f.includes(`${path.sep}tests${path.sep}`) || f.startsWith(`tests${path.sep}`);

function walk(abs, recurse, out = []) {
  let entries = [];
  try { entries = fs.readdirSync(abs, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const full = path.join(abs, e.name);
    if (e.isDirectory()) {
      if (recurse && e.name !== 'node_modules' && !e.name.startsWith('.')) walk(full, recurse, out);
    } else out.push(full);
  }
  return out;
}

/** Every first-party module expected to be USED by something. */
export function shippableModules(repo = REPO) {
  const out = [];
  for (const root of INVENTORY_ROOTS) {
    const abs = path.join(repo, root.dir);
    for (const full of walk(abs, root.recurse)) {
      const ext = path.extname(full);
      if (!root.exts.includes(ext)) continue;
      if (isTestFile(full)) continue;
      const rel = path.relative(repo, full).split(path.sep).join('/'); // POSIX-style always: repo-relative keys must not vary by OS
      out.push({ base: path.basename(full, ext), file: path.basename(full), rel });
    }
  }
  return out;
}

/** Files that could contain a caller. */
function callerFiles(repo = REPO) {
  const out = [];
  for (const r of CALLER_ROOTS) {
    const abs = path.join(repo, r);
    let st; try { st = fs.statSync(abs); } catch { continue; }
    if (st.isFile()) { out.push(abs); continue; }
    for (const f of walk(abs, true)) if (CALLER_EXTS.has(path.extname(f))) out.push(f);
  }
  return out;
}

/**
 * INVOCATION-SHAPED match. The whole correction lives here.
 *
 * A caller references the file either inside a quoted string — covering `import ... from '...'`,
 * `require('...')`, npm scripts, and a workflow's `run:` — or directly after node/bash/sh. A bare
 * mention in prose does not match, which is what let a comment wire a module in v1.
 */
export function callerPattern(fileName) {
  const q = fileName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // eslint-disable-next-line no-useless-escape
  return new RegExp(`["'\`][^"'\`\\n]*${q}|(?:node|bash|sh|exec|spawn\\w*)\\s+[^\\n]*${q}`);
}

/**
 * Strip comments BEFORE matching. The invocation branch of callerPattern (`node <file>`) matches a
 * usage example in a header comment exactly as it matches a real command line — which is how, after
 * this gate already fixed "a bare prose mention wired a module in v1", a `node scripts/…measure.mjs`
 * line inside a comment quietly re-opened it (an independent regrade, 2026-07-23, found correction-
 * detect-measure.mjs reported "wired" by three comment/string mentions, one of them this file's own
 * HELD reason). Removing comments closes the comment form of that hole.
 *
 * Conservative by construction: over-stripping a `//` that lives inside a string (a URL) can only ever
 * DROP a candidate line, never invent one — and a genuine caller is an import / require / node-exec,
 * never a URL — so this can hide a prose mention but cannot hide a real caller. The `[^:]` guard keeps
 * `https://…` from eating its own line. String LITERALS that name a module (e.g. a documentation
 * string) are deliberately NOT stripped — that is a separate, rarer shape, and the module it would
 * mis-wire here is instead classified honestly in STANDALONE.
 */
export function stripComments(src, ext) {
  const jsLike = ['.mjs', '.js', '.cjs', '.ts', '.mts'].includes(ext);
  const shLike = ['.sh', '.yml', '.yaml'].includes(ext);
  if (!jsLike && !shLike) return src;                // .json has no line-comment syntax
  // ONLY blank a line that is ENTIRELY a comment (trimmed, it starts with the comment marker). This is
  // the deliberately narrow, provably-safe version. An earlier attempt span-matched `/*…*/` globally and
  // a `/*` sitting inside a line-comment made it swallow real code across many lines — it hid
  // sign-bundle.mjs's genuine caller in self-update.mjs:353 (execFileSync([... 'scripts/sign-bundle.mjs'])).
  // A REAL invocation never lives on a whole-line-comment line, so this cannot hide a caller; block and
  // inline comments are left untouched (a caller-shaped mention there is rare and not worth the span risk),
  // and JSDoc `*` bodies are NOT matched (a `*gen()` line is real code). Every false caller the regrade
  // found — `// … scripts/…measure.mjs` usage examples — is a whole-line `//`, so this closes exactly it.
  const marker = jsLike ? '//' : '#';
  return src.split('\n').map((l) => (l.trim().startsWith(marker) ? '' : l)).join('\n');
}

/** Count REAL callers. Tests excluded deliberately: all seven failures had passing tests. */
export function callersOf(mod, files, repo = REPO) {
  const re = callerPattern(mod.file);
  const hits = [];
  for (const f of files) {
    const rel = path.relative(repo, f).split(path.sep).join('/');
    if (rel === mod.rel) continue;              // self
    if (isTestFile(rel)) continue;              // a test is not a caller
    let src = '';
    try { src = fs.readFileSync(f, 'utf8'); } catch { continue; }
    if (re.test(stripComments(src, path.extname(f)))) hits.push(rel);
  }
  return hits;
}

export function audit({ repo = REPO, standalone = STANDALONE, held = HELD } = {}) {
  const dupes = [];
  const seen = new Map();
  for (const [name, why] of standalone) {
    if (seen.has(name)) dupes.push(name); else seen.set(name, why);
  }

  const files = callerFiles(repo);
  const all = shippableModules(repo);
  const rows = [];
  for (const m of all) {
    if (seen.has(m.base)) { rows.push({ ...m, state: 'exempt', why: seen.get(m.base) }); continue; }
    if (held[m.base]) { rows.push({ ...m, state: 'held', why: held[m.base] }); continue; }
    const callers = callersOf(m, files, repo);
    rows.push({ ...m, state: callers.length ? 'wired' : 'unwired', callers });
  }
  return { rows, dupes, inventory: all.length };
}

/**
 * ── WHAT CHANGED, 2026-07-24: TWO NEW CHECK CLASSES ─────────────────────────────────────────────
 *
 * This gate closes THE PREVIOUS GAP: everything above proves a MODULE has a CALLER — an import, a
 * require, an npm/yml `run:` line. That is the right predicate for a module. It is the wrong
 * predicate for a HOOK and for a LESSON, and three real instances found the seam on 2026-07-24:
 *
 *   1. scripts/capability-audit.mjs — a module with no caller. THIS gate already caught it (HELD,
 *      above). Proof the existing predicate works when the thing being checked really is a module.
 *   2. plugin/scripts/route-dispatch.sh — a PreToolUse gate, written 2026-07-13, never added to
 *      ~/.claude/settings.json. This gate MISSED it, because "wired" for a hook does not mean
 *      "some file mentions my filename" — hook-shim.mjs's dispatch table happens to quote every
 *      hook's filename, so the module predicate stumbles onto the right answer for anything shipped
 *      through hooks.json, BY COINCIDENCE OF QUOTING STYLE, and has ZERO visibility into
 *      ~/.claude/settings.json — the one file that proves a hook is actually LIVE on THIS machine
 *      rather than merely shipped in the plugin payload. That is a different question, and nothing
 *      above asked it.
 *   3. L16-parallel-by-default (~/.config/ruvnet-brain/lessons.json) — RATIFIED, taught FOUR times,
 *      and never once delivered in any session, because its trigger `choose-work` was never
 *      requested by any event in plugin/scripts/lesson-hooks.sh's dispatch table. A lesson's
 *      trigger is not a module either — no import, no require, nothing the predicate above can see.
 *
 * Same root failure as ADR-037's original defect (a gap in the shape of the exact bug the gate
 * exists to prevent), different surface. Two new, narrow predicates, each modelling the REAL
 * mechanism Claude Code / the lesson dispatcher actually uses, not a generic text search:
 *
 *   CHECK B — HOOK WIRING. Walks the real reachability chain: plugin/hooks/hooks.json (what we
 *   ship) → hook-shim.mjs's own TABLE (resolving its id-based indirection explicitly, since a hook
 *   id like "route-dispatch" is not the string "route-dispatch.sh") → this repo's own
 *   .claude/settings.json → the user's REAL ~/.claude/settings.json (what is actually installed on
 *   THIS machine — never checked before). One further hop is closed by a small fixed-point pass
 *   (the unprompted-speech runtime spawns anticipate.sh/lesson-hooks.sh as candidate producers),
 *   reusing this file's own invocation-shaped predicate (`callerPattern`/`stripComments`) but
 *   restricted to files already PROVEN reachable from a real hook entry point — not "does anything
 *   in the repo mention it", which is the weaker, accidentally-right-sometimes question above.
 *
 *   CHECK C — LESSON-TRIGGER WIRING. Every ratified/active lesson names a `trigger`
 *   (scripts/lesson-store.mjs's TRIGGERS enum). plugin/scripts/lesson-hooks.sh's
 *   `case "$EVENT" in` block is the single authority on which triggers any real Claude Code event
 *   actually requests. A trigger no branch requests is INERT — the store says armed, the machine
 *   says unconnected, exactly the L16 finding — and is reported loudly, by name, every run.
 *
 * BOTH checks read HOOK_PLUMBING/HOOK_HELD in the same spirit as STANDALONE/HELD above: explicit,
 * printed every run, a true reason required — never a silent exemption.
 *
 * THE --check DECISION, made deliberately (not a default carried over from the module check):
 *   • Check B (hook wiring) HARD-FAILS on a genuinely new unwired hook — same as an unwired module
 *     above, because a hook script IS a shippable module: this repo owns hooks.json, this repo's
 *     own .claude/settings.json, and (per HOOK_PLUMBING/HOOK_HELD) can name every known exception.
 *     kling-preflight.sh is the one PRE-EXISTING, already-documented gap (STANDALONE says the same
 *     thing above) — it is HELD, not unwired, so today's run does not break release.mjs for a
 *     condition this task did not introduce and was not asked to fix.
 *   • Check C (lesson triggers) is ADVISORY ONLY, NEVER fails --check, by deliberate design: the
 *     lesson store lives at ~/.config/ruvnet-brain/lessons.json (or $RUVNET_LESSON_STORE) — per-user,
 *     per-machine state OUTSIDE this repo. A fresh machine has none (loadLessons() degrades to []
 *     gracefully, not a failure). Hard-failing the ship path on the CONTENTS of a file the repo does
 *     not own, cannot reproduce in CI, and varies by whose machine runs it would gate a push on data
 *     that has nothing to do with the commit being shipped. It is reported loudly instead — printed
 *     every run, impossible to miss — which is the same bar HELD already sets for a known gap: never
 *     silent, never blocking.
 */

const HOOK_EVENTS = ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'SessionEnd', 'PreCompact', 'Stop'];
const HOOK_EVENT_RE = new RegExp(`(${HOOK_EVENTS.join('|')})[^.\\n]{0,40}?\\b(hook|gate)\\b`, 'i');

/**
 * Files that MENTION a hook event in their header but are plumbing, not a hook body: a dispatcher, a
 * shared parser, a shared logger. Needed because the header heuristic below is deliberately loose —
 * hook-input.mjs's own header reads "the ONE parser every PreToolUse gate uses", which matches
 * "PreToolUse gate" exactly as a genuine self-declaration would. Same STANDALONE-style honesty bar:
 * explicit, printed every run, a TRUE reason — the fix for a heuristic false positive is a named
 * exception, not a cleverer regex that will just find the next false positive.
 */
const HOOK_PLUMBING = [
  ['hook-shim.mjs', 'the Stable Spine dispatcher — routes EVERY event via its own TABLE (parsed below); '
    + 'it is what hooks.json calls, not a single-event hook body itself'],
  ['hook-input.mjs', 'the shared JSON-payload parser "every PreToolUse gate uses" (its own words) — a '
    + 'library, never itself registered as a hook'],
  ['gate-receipt.sh', 'the shared receipt-logger a blocking gate calls just before it exits non-zero — a '
    + 'library, never itself registered as a hook'],
  ['unprompted-runtime.mjs', 'the unprompted-speech chokepoint (ADR-040) — registered once in hooks.json, '
    + 'and itself spawns anticipate.sh + lesson-hooks.sh as candidate producers; it is the runtime, not a '
    + 'single-purpose hook body'],
  ['update-apply.mjs', 'the Stable Spine writer — a human/nightly CLI (see STANDALONE above), not a hook body'],
];
const HOOK_PLUMBING_NAMES = new Set(HOOK_PLUMBING.map(([n]) => n));

/**
 * DELIBERATELY HELD, same bar as HELD above: a hook-intended script genuinely not reachable from
 * hooks.json or any settings.json today, and NOT a gap this check can silently close — the owner's
 * call, already recorded once (STANDALONE's kling-preflight entry above) and reproduced here so
 * --check does not fail the ship path on a pre-existing, already-documented, non-regression condition.
 */
const HOOK_HELD = {
  'kling-preflight.sh': 'PreToolUse (Bash) gate — ships inert by design (SECURITY.md), ownership moved to '
    + 'the Kling skill by ADR-0014 (confirmed live: a copy ships at '
    + '~/.claude/skills/klingai/scripts/kling-preflight.sh). Not currently wired into plugin/hooks/'
    + 'hooks.json, this repo\'s .claude/settings.json, or ~/.claude/settings.json — matching '
    + 'STANDALONE\'s own entry for this file above. Honestly dormant until a user opts in, not a silent '
    + 'gap this check introduces.',
};

/** Read+JSON.parse a file. null on ANY failure (missing, unreadable, malformed) — never throws. */
function readJsonSafe(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

/** Every `command` string inside a hooks.json / settings.json shaped `{ hooks: {...} }` document. */
function commandStrings(hooksNode) {
  const out = [];
  const walk = (node) => {
    if (Array.isArray(node)) { node.forEach(walk); return; }
    if (node && typeof node === 'object') {
      if (typeof node.command === 'string') out.push(node.command);
      for (const v of Object.values(node)) walk(v);
    }
  };
  walk(hooksNode);
  return out;
}

/** Plugin-script basenames (.mjs/.sh) mentioned literally in one command string. */
function basenamesIn(cmd) { return cmd.match(/[\w.-]+\.(?:mjs|sh)\b/g) || []; }

/** The hook-shim dispatch id passed as hook-shim.mjs's first CLI argument, if this command calls it. */
function hookShimIdIn(cmd) {
  const m = cmd.match(/hook-shim\.mjs["'`]?\s+([a-zA-Z][\w-]*)/);
  return m ? m[1] : null;
}

/** hook-shim.mjs's own dispatch TABLE: id -> file. Parsed, not re-implemented — it IS the authority. */
function hookShimTable(repo) {
  let src = '';
  try { src = fs.readFileSync(path.join(repo, 'plugin/scripts/hook-shim.mjs'), 'utf8'); } catch { return {}; }
  const map = {};
  const re = /'([\w-]+)':\s*{\s*file:\s*'([\w.-]+)'/g;
  let m; while ((m = re.exec(src))) map[m[1]] = m[2];
  return map;
}

/**
 * A hook body self-declares its event in its header — "a UserPromptSubmit hook", "PreToolUse gate on
 * Bash" — read from a handful of real headers in this repo (ADR-037's own convention: read a few
 * headers to see the shape). Deliberately loose; HOOK_PLUMBING above is the deliberate, honest
 * correction for where it over-fires, rather than a fragile attempt at a perfect regex.
 */
function hookHeaderDeclares(src) { return HOOK_EVENT_RE.test(src.slice(0, 1600)); }

/**
 * CHECK B — HOOK WIRING. See the file-level comment above for the full reasoning. Walks the real
 * chain from the real entry points (plugin/hooks/hooks.json, this repo's .claude/settings.json, the
 * user's actual ~/.claude/settings.json) through hook-shim.mjs's id-based indirection, then closes
 * one further hop with a small fixed-point pass restricted to files already proven reachable.
 */
export function hookWiringAudit({
  repo = REPO,
  homeSettingsFile = path.join(os.homedir(), '.claude', 'settings.json'),
  held = HOOK_HELD,
} = {}) {
  const table = hookShimTable(repo);
  const reached = new Map(); // basename -> Set(reason)
  const add = (name, reason) => {
    if (!name) return;
    if (!reached.has(name)) reached.set(name, new Set());
    reached.get(name).add(reason);
  };

  const scanConfig = (file, label) => {
    const doc = readJsonSafe(file);
    if (!doc || !doc.hooks) return;
    for (const cmd of commandStrings(doc.hooks)) {
      for (const b of basenamesIn(cmd)) add(b, label);
      const id = hookShimIdIn(cmd);
      if (id && table[id]) add(table[id], `${label} (hook-shim id "${id}")`);
    }
  };
  scanConfig(path.join(repo, 'plugin/hooks/hooks.json'), 'plugin/hooks/hooks.json');
  scanConfig(path.join(repo, '.claude/settings.json'), '.claude/settings.json (this repo)');
  scanConfig(homeSettingsFile, '~/.claude/settings.json (this machine)');

  // Fixed point: anything already reachable may itself spawn another plugin script by a real,
  // invocation-shaped reference — reusing the module check's own predicate, never a comment.
  const scriptsDir = path.join(repo, 'plugin/scripts');
  let all = [];
  try { all = fs.readdirSync(scriptsDir).filter((f) => /\.(mjs|sh)$/.test(f)); } catch { /* no dir */ }
  for (let i = 0; i < 10; i++) {
    let changed = false;
    for (const from of [...reached.keys()]) {
      let src = ''; try { src = fs.readFileSync(path.join(scriptsDir, from), 'utf8'); } catch { continue; }
      const stripped = stripComments(src, path.extname(from));
      for (const cand of all) {
        if (reached.has(cand)) continue;
        if (callerPattern(cand).test(stripped)) { add(cand, `spawned by plugin/scripts/${from}`); changed = true; }
      }
    }
    if (!changed) break;
  }

  const rows = [];
  for (const f of all) {
    if (HOOK_PLUMBING_NAMES.has(f)) continue; // plumbing, not a hook body — never part of the census
    let src = ''; try { src = fs.readFileSync(path.join(scriptsDir, f), 'utf8'); } catch { continue; }
    const declared = hookHeaderDeclares(src);
    const isReached = reached.has(f);
    if (!declared && !isReached) continue; // not hook-intended at all — outside the census
    if (isReached) rows.push({ file: f, state: 'wired', sources: [...reached.get(f)] });
    else if (held[f]) rows.push({ file: f, state: 'held', why: held[f] });
    else rows.push({ file: f, state: 'unwired' });
  }
  return { rows, plumbing: HOOK_PLUMBING };
}

/** The trigger tokens requested by lesson-hooks.sh's `case "$EVENT" in` block — the sole authority. */
function lessonHooksRequestedTriggers(repo) {
  let src = '';
  try { src = fs.readFileSync(path.join(repo, 'plugin/scripts/lesson-hooks.sh'), 'utf8'); } catch { return new Set(); }
  const stripped = stripComments(src, '.sh');
  const requested = new Set();
  const re = /TRIGGERS="([^"]*)"/g;
  let m;
  while ((m = re.exec(stripped))) { for (const t of m[1].split(/\s+/)) if (t) requested.add(t); }
  return requested;
}

/**
 * CHECK C — LESSON-TRIGGER WIRING. See the file-level comment above for the full reasoning
 * (advisory-only, deliberately, because the store is per-user/per-machine state outside this repo).
 */
export function lessonTriggerAudit({ repo = REPO, lessonsFile = undefined } = {}) {
  const requested = lessonHooksRequestedTriggers(repo);
  const lessons = loadLessons(lessonsFile);
  const live = lessons.filter((l) => !l.demoted && (l.status === STATUS.RATIFIED || l.status === STATUS.ACTIVE));
  const labelOf = (trigger) => Object.values(TRIGGERS).find((t) => t.key === trigger)?.label || trigger;
  const inert = live
    .filter((l) => !requested.has(l.trigger))
    .map((l) => ({ id: l.id, trigger: l.trigger, label: labelOf(l.trigger) }));
  return { requested: [...requested], checked: live.length, inert };
}

/**
 * ── CHECK D — INSTRUMENT WIRING (added 2026-07-27) ──────────────────────────────────────────────
 *
 * THE FAILURE THIS EXISTS TO END, and it is the same failure one layer up. Everything above proves
 * a MODULE has a CALLER and a HOOK has an EVENT. Neither predicate can see an INSTRUMENT: a
 * measuring device that exists, is tested, has real exit-code semantics — and is reachable only by
 * a human who remembers to type it. An independent grader traced ~40% of this project's QE deficit
 * to exactly six of them:
 *
 *     qe:ux · falsify · eval:gate · REQUIRE_BRAIN · CAP_QUESTIONS · proactivity-metrics
 *
 * Every one passed Check A trivially — `scripts/falsify.mjs` IS referenced in package.json, which
 * is inside CALLER_ROOTS, so the module check reported it wired and was RIGHT about the question it
 * asked. An npm alias is a NAME for an instrument, not a TRIGGER for it. Nobody types
 * `npm run falsify` on a schedule; that is the whole point of building the instrument.
 *
 * So the predicate here is deliberately narrower than Check A's: a TRIGGER is a surface that runs
 * something WITHOUT a human typing it — a GitHub workflow, the ship path (scripts/release.mjs), or
 * a git hook. package.json is explicitly NOT a trigger surface, which is the entire correction.
 *
 * DERIVED DENOMINATOR, never a hand list (the same discipline as shippableModules() above, and the
 * reason a future orphaned instrument is caught without anyone updating this file):
 *   • every key of package.json `scripts` — read from the file, not enumerated here;
 *   • every ALL-CAPS `process.env.X` knob read anywhere on the QE surface (plugin/test/*.mjs,
 *     scripts/qe/**), found by readdir + regex. That second half is what makes REQUIRE_BRAIN and
 *     CAP_QUESTIONS visible at all — they are instruments with no npm alias to hide behind.
 *
 * An unclassified knob FAILS rather than being ignored, so the next `process.env.SOMETHING` added
 * to the test harness cannot arrive silently.
 */

/** Surfaces that run something with NO human typing it. package.json is deliberately absent. */
const TRIGGER_SURFACES = [
  { dir: '.github/workflows', exts: ['.yml', '.yaml'] },   // CI + anything scheduled
  { file: 'scripts/release.mjs' },                          // the ship path
  { dir: 'scripts/git-hooks', anyFile: true },              // core.hooksPath → pre-push
];

function triggerSurfaceFiles(repo = REPO) {
  const out = [];
  for (const s of TRIGGER_SURFACES) {
    if (s.file) { const f = path.join(repo, s.file); if (fs.existsSync(f)) out.push(f); continue; }
    let entries = [];
    try { entries = fs.readdirSync(path.join(repo, s.dir), { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (!e.isFile()) continue;
      if (!s.anyFile && !s.exts.includes(path.extname(e.name))) continue;
      out.push(path.join(repo, s.dir, e.name));
    }
  }
  return out;
}

/**
 * The leading invocation of an npm script's command, flags and shell operators dropped:
 *   `vitest run tests/unit --coverage`  -> `vitest run tests/unit`
 *   `node scripts/eval-brain.mjs --gate` -> `scripts/eval-brain.mjs`
 * Needed because ci.yml runs `npx vitest run tests/unit --reporter=dot` — the WORK is triggered
 * even though the ALIAS is not, and calling that an orphan would be a false positive.
 */
export function invocationPhrase(cmd) {
  // Runner noise that carries no meaning about WHAT is being run. `--yes` is here because it sits
  // BETWEEN the runner and its target (`npx --yes @scope/tool`), so breaking on the first dash would
  // throw the target away and yield an empty phrase.
  const RUNNER = new Set(['npx', 'node', 'exec', '--yes', '-y']);
  const head = String(cmd).split(/\s+(?:&&|\|\||;|\|)\s+/)[0];
  const toks = [];
  for (const t of head.split(/\s+/).filter(Boolean)) {
    if (RUNNER.has(t)) continue;
    if (t.startsWith('-')) break;
    toks.push(t);
  }
  return toks.join(' ');
}

/** Script files an npm command actually executes. */
const commandTargets = (cmd) => [...new Set(String(cmd).match(/[\w./@-]+\.(?:mjs|js|cjs|sh)\b/g) || [])];

/** ALL-CAPS env knobs read on the QE surface — the instruments with no npm alias to hide behind. */
const QE_KNOB_ROOTS = [
  { dir: 'plugin/test', exts: ['.mjs'], recurse: false },
  { dir: 'scripts/qe', exts: ['.mjs'], recurse: true },
];
export function qeEnvKnobs(repo = REPO) {
  const found = new Map(); // NAME -> Set(file)
  for (const root of QE_KNOB_ROOTS) {
    for (const full of walk(path.join(repo, root.dir), root.recurse)) {
      if (!root.exts.includes(path.extname(full))) continue;
      let src = ''; try { src = fs.readFileSync(full, 'utf8'); } catch { continue; }
      const rel = path.relative(repo, full).split(path.sep).join('/');
      for (const m of stripComments(src, path.extname(full)).matchAll(/process\.env\.([A-Z][A-Z0-9_]{2,})/g)) {
        if (!found.has(m[1])) found.set(m[1], new Set());
        found.get(m[1]).add(rel);
      }
    }
  }
  return found;
}

/**
 * npm scripts that a human runs on purpose — a trigger would be WRONG, not merely missing. Same
 * honesty bar as STANDALONE above: explicit, printed every run, a TRUE reason required.
 */
const INSTRUMENT_STANDALONE = [
  ['test:all', 'convenience aggregator over three suites that are each already triggered '
    + 'individually (ci.yml runs test:unit/test:cov/npm test; integration-linux.yml runs the '
    + 'integration suite; release.mjs gates B and C run npm test + vitest). Triggering it too would '
    + 'run every suite twice per ship.'],
  ['eval', 'the ungated table-only mode of the eval harness. The GATED form (eval:gate) is the '
    + 'instrument and is triggered from release.mjs step Q; running the ungated mode automatically '
    + 'would print a table with no verdict attached to it.'],
  ['eval:record', 'writes evals/baseline.json. eval-brain.mjs\'s own header: "a baseline that '
    + 'silently follows the code is a ratchet with no teeth." Recording MUST stay a deliberate human '
    + 'act — automating it is the one change that would destroy the gate it feeds.'],
  // FOUND BY THIS CHECK ON ITS FIRST RUN AGAINST A MAIN IT HAD NEVER SEEN (2026-07-27): claims:fix
  // landed upstream hours earlier and CHECK D flagged it immediately. That is the gate doing its job
  // on code its author never wrote, which is the only evidence that matters for a gate.
  ['claims:fix', 'the WRITER half of the claims gate, and claims-verify.mjs is explicit that it must '
    + 'stay a human act: "--fix is the ONLY writing path; the gate itself never mutates a surface." '
    + 'Its READER half (claims:verify) is triggered by ci.yml. Automating the writer would make the '
    + 'advertised numbers follow the code instead of gating it — identical in kind to eval:record '
    + 'below, and the same reason that one may never be triggered either.'],
  ['metaharness:receipts', 'diagnostic printer for the routing ledger (the /savings skill reads it). '
    + 'It has no verdict and no exit-code semantics — there is nothing for a trigger to gate on.'],
  ['route:cheap', 'the cheap-routing dispatcher itself — a tool invoked at dispatch time by an agent '
    + 'or a human, not a check that runs on a schedule.'],
  ['route:receipt', 'writes a subagent routing receipt at the moment a dispatch happens; it is '
    + 'called by the dispatch, never by a clock.'],
  ['metaharness:fix', 'one-shot historical repair (--apply), already exempt as a module above; kept '
    + 'for the record. Re-running it on a schedule would repair something already repaired.'],
  ['metaharness:check', 'the read-only half of that same one-shot repair — it answers "did the '
    + '2026-07-07 memRetrieve fix survive?", a question a human asks, not a per-ship gate.'],
];

/**
 * DELIBERATELY HELD — an instrument that SHOULD have a trigger and does not yet, with the bar it
 * must clear. A separate category from STANDALONE on purpose: filing a real gap under "a human runs
 * it" is the small lie this whole file exists to stop. Held work is VISIBLE work, printed every run,
 * and (like module HELD above) does not fail --check.
 */
const INSTRUMENT_HELD = {
  'doc:currency': 'ADR-034 / DDD-0008 document-currency gate. Its OWN header names its home — '
    + '"--check  exit 1 on a real violation (CI / pre-push)" — and neither ci.yml nor the pre-push '
    + 'hook invokes it, so the file documents a trigger that does not exist. THE BAR: measure its '
    + 'actual result on today\'s tree first, then add it to release.mjs step Q in WARN mode like the '
    + 'six instruments above. Wiring it blind is how six unproven gates become a wall of red.',
  'status:check': 'ADR-0024 anti-faking gate (no script may ASSERT a terminal success status). Same '
    + 'shape and same bar as doc:currency: measure, then wire advisory, then promote on a green '
    + 'measurement. Named here rather than exempted, because "a human runs it" would not be true.',
  'catalog:refresh': 'refresh-model-catalog.mjs\'s own header says "Run nightly (the anti-rot '
    + 'mechanism)". VERIFIED LIVE 2026-07-27 that the nightly it refers to does NOT run it: '
    + 'com.ruvnet.model-refresh is loaded, but its ProgramArguments invoke '
    + '~/.claude/helpers/refresh-models.cjs — a different script for a different catalog. So the '
    + 'committed OpenRouter snapshot that ci.yml\'s catalog:verify enforces against is refreshed by '
    + 'hand only. THE BAR: a real scheduler (in-repo workflow or a plist that names THIS file), not '
    + 'an exemption claiming an out-of-repo nightly that measurement says is not there.',
  sbom: 'CycloneDX SBOM generation, documented in SECURITY.md and proposed as a pre-publish step by '
    + 'docs/research/npm-provenance-plan.md — a plan that is not accepted, so the trigger it '
    + 'describes does not exist. THE BAR: that plan lands (npm provenance workflow), at which point '
    + 'the SBOM regenerates in the same job that publishes.',
};

/**
 * QE env knobs, classified. `instrument: true` means a trigger surface MUST set it somewhere, or it
 * is inert by construction — the REQUIRE_BRAIN case exactly. `instrument: false` is configuration:
 * it has a correct default and setting it is a deployment choice, not a verdict.
 */
const ENV_KNOBS = {
  REQUIRE_BRAIN: { instrument: true, why: 'promotes a SKIPPED capability battery to a FAILURE '
    + '(run-tests.mjs:193 and :227). Unset, a runner with no brain or a cold model cache prints a '
    + 'loud warning and exits 0 — which is exactly how "51/51 checks passed" can be true while the '
    + 'product guarantee was never measured.' },
  CAP_QUESTIONS: { instrument: true, why: 'selects the battery\'s question set (run-tests.mjs:199). '
    + 'Unset, the battery only ever asks the 9 TUNED questions; '
    + 'plugin/test/capability-questions.heldout.json — 10 questions, zero overlap with the tuned set '
    + '— is the held-out generalisation check and nothing pointed at it.' },
  RUVNET_BRAIN_KB: { instrument: false, why: 'configuration, not an instrument: it names WHERE the '
    + 'brain lives and has a correct default (~/.cache/ruvnet-brain/kb). Setting it changes which '
    + 'corpus is measured, never whether a failure counts.' },
};

/** CHECK D. See the block comment above for the full reasoning. */
export function instrumentAudit({
  repo = REPO,
  standalone = INSTRUMENT_STANDALONE,
  held = INSTRUMENT_HELD,
  knobs = ENV_KNOBS,
} = {}) {
  const pkg = readJsonSafe(path.join(repo, 'package.json')) || {};
  const scripts = pkg.scripts || {};
  const surfaces = triggerSurfaceFiles(repo).map((f) => ({
    rel: path.relative(repo, f).split(path.sep).join('/'),
    src: stripComments(fs.readFileSync(f, 'utf8'), path.extname(f) || '.sh'),
  }));

  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const triggersFor = (name, cmd) => {
    const hits = [];
    // Shell form (`npm run qe:ux`, how a workflow writes it) OR the args-array form
    // (`spawnSync('npm', ['run', 'qe:ux'])`, how release.mjs writes it — argv arrays never produce
    // the literal phrase, which this gate's first run proved by missing its own wiring). The quoted
    // token must be the WHOLE string between the quotes, so prose still wires nothing.
    const alias = new RegExp(`npm\\s+(?:run|run-script)\\s+${esc(name)}(?![\\w:-])`);
    // eslint-disable-next-line no-useless-escape
    const quoted = new RegExp(`["'\`]${esc(name)}["'\`]`);
    const bare = name === 'test' ? /npm\s+(?:test|t)(?![\w:-])/ : null;
    const phrase = invocationPhrase(cmd);
    for (const { rel, src } of surfaces) {
      if (alias.test(src) || quoted.test(src) || (bare && bare.test(src))) hits.push(`${rel} (npm run ${name})`);
      else if (phrase.length >= 4 && src.includes(phrase)) hits.push(`${rel} (${phrase})`);
      else if (commandTargets(cmd).some((t) => callerPattern(t).test(src))) hits.push(`${rel} (invokes its script)`);
    }
    return hits;
  };

  const direct = new Map();
  for (const [name, cmd] of Object.entries(scripts)) {
    const hits = triggersFor(name, cmd);
    if (hits.length) direct.set(name, hits);
  }
  // Fixed point: a TRIGGERED script that itself runs `npm run X` triggers X too.
  for (let i = 0; i < 10; i++) {
    let changed = false;
    for (const from of [...direct.keys()]) {
      for (const m of String(scripts[from] || '').matchAll(/npm\s+(?:run|run-script)\s+([\w:.-]+)/g)) {
        if (scripts[m[1]] && !direct.has(m[1])) { direct.set(m[1], [`via npm script "${from}"`]); changed = true; }
      }
    }
    if (!changed) break;
  }

  const exempt = new Map(standalone);
  const rows = [];
  for (const [name, cmd] of Object.entries(scripts)) {
    if (direct.has(name)) { rows.push({ name, cmd, state: 'triggered', triggers: direct.get(name) }); continue; }
    if (exempt.has(name)) { rows.push({ name, cmd, state: 'exempt', why: exempt.get(name) }); continue; }
    if (held[name]) { rows.push({ name, cmd, state: 'held', why: held[name] }); continue; }
    rows.push({ name, cmd, state: 'orphan' });
  }

  // Env knobs: SET by a trigger surface (`NAME=` in shell/JS, `NAME:` in a workflow env: block)?
  const envRows = [];
  for (const [name, readers] of [...qeEnvKnobs(repo)].sort()) {
    const setRe = new RegExp(`\\b${esc(name)}\\s*[:=]`);
    const setBy = surfaces.filter((s) => setRe.test(s.src)).map((s) => s.rel);
    const k = knobs[name];
    if (!k) { envRows.push({ name, readers: [...readers], state: 'unclassified' }); continue; }
    if (!k.instrument) { envRows.push({ name, readers: [...readers], state: 'config', why: k.why }); continue; }
    envRows.push({ name, readers: [...readers], why: k.why, setBy, state: setBy.length ? 'triggered' : 'orphan' });
  }

  return { rows, envRows, surfaces: surfaces.map((s) => s.rel), inventory: rows.length };
}

const invokedDirectly = process.argv[1]
  && path.resolve(process.argv[1]).endsWith(`wired-check${path.extname(process.argv[1])}`);

if (invokedDirectly) {
  const { rows, dupes, inventory } = audit();
  const by = (s) => rows.filter((r) => r.state === s);
  const unwired = by('unwired');

  const hookAudit = hookWiringAudit();
  const hookBy = (s) => hookAudit.rows.filter((r) => r.state === s);
  const hookUnwired = hookBy('unwired');

  const lessonAudit = lessonTriggerAudit();

  const instr = instrumentAudit();
  const instrBy = (s) => instr.rows.filter((r) => r.state === s);
  const instrOrphan = instrBy('orphan');
  const envOrphan = instr.envRows.filter((r) => r.state === 'orphan');
  const envUnclassified = instr.envRows.filter((r) => r.state === 'unclassified');

  if (!argv.includes('--quiet')) {
    console.log(`\n  ${inventory} first-party module(s) in the inventory`);
    console.log(`    ${by('wired').length} wired · ${by('exempt').length} exempt · `
      + `${by('held').length} held · ${unwired.length} UNWIRED\n`);

    for (const u of unwired) console.log(`    ✗ ${u.rel}  — built, and invoked by nothing`);
    if (unwired.length) {
      console.log(`\n  A module with no caller is not a feature. Either wire it to a real user path,`);
      console.log(`  or add it to STANDALONE in this file WITH A TRUE REASON.\n`);
    }

    // Every exemption, every run. v1 never printed these, so 3 false reasons rotted unseen for a
    // day inside the gate built to stop exactly that.
    console.log(`  ${by('exempt').length} exempt — no caller required, and why:\n`);
    for (const e of by('exempt')) console.log(`    ○ ${e.rel}\n       ${e.why}`);

    console.log(`\n  ${by('held').length} HELD — built, not wired, and the bar each must clear:\n`);
    for (const h of by('held')) console.log(`    ⏸ ${h.rel}\n       ${h.why}\n`);

    if (dupes.length) console.log(`  ✗ DUPLICATE exemption(s): ${dupes.join(', ')}\n`);

    // ── CHECK B: HOOK WIRING ──────────────────────────────────────────────────────────────────
    console.log(`\n  ── HOOK WIRING — plugin/scripts/*.sh|*.mjs vs plugin/hooks/hooks.json, `
      + `.claude/settings.json, ~/.claude/settings.json ──\n`);
    console.log(`  ${hookAudit.rows.length} hook-intended script(s) in the census`);
    console.log(`    ${hookBy('wired').length} wired · ${hookBy('held').length} held · `
      + `${hookUnwired.length} UNWIRED\n`);

    for (const u of hookUnwired) {
      console.log(`    ✗ plugin/scripts/${u.file}  — declares a hook event and is invoked by nothing`);
    }
    if (hookUnwired.length) {
      console.log(`\n  A hook script nothing points at will never fire. Wire it into hooks.json or a`);
      console.log(`  settings.json, or add it to HOOK_HELD in this file WITH A TRUE REASON.\n`);
    }

    for (const h of hookBy('held')) console.log(`    ⏸ plugin/scripts/${h.file}\n       ${h.why}\n`);

    for (const w of hookBy('wired')) {
      console.log(`    ✓ plugin/scripts/${w.file}\n       via ${w.sources.join('; ')}`);
    }

    console.log(`\n  ${HOOK_PLUMBING.length} plumbing file(s) excluded from the census (dispatchers/`
      + `parsers/loggers, not hook bodies), and why:\n`);
    for (const [n, why] of HOOK_PLUMBING) console.log(`    ○ plugin/scripts/${n}\n       ${why}`);

    // ── CHECK C: LESSON-TRIGGER WIRING (advisory — see the file-level comment for why) ─────────
    console.log(`\n  ── LESSON-TRIGGER WIRING — ratified lessons vs plugin/scripts/lesson-hooks.sh's `
      + `case block ──\n`);
    console.log(`  ${lessonAudit.checked} ratified/active lesson(s) checked (requested triggers: `
      + `${lessonAudit.requested.join(', ') || '(none)'})`);
    console.log(`    ${lessonAudit.inert.length} INERT\n`);
    for (const l of lessonAudit.inert) {
      console.log(`    ✗ ${l.id}  — trigger "${l.trigger}" (${l.label}) is ratified but NO event `
        + `requests it; this lesson will NEVER be delivered`);
    }
    if (lessonAudit.inert.length) {
      console.log(`\n  ADVISORY ONLY — the lesson store is per-user machine state, not part of this`);
      console.log(`  repo, so this never fails --check. Fix by adding the trigger to a case branch in`);
      console.log(`  plugin/scripts/lesson-hooks.sh.\n`);
    }

    // ── CHECK D: INSTRUMENT WIRING ────────────────────────────────────────────────────────────
    console.log(`\n  ── INSTRUMENT WIRING — package.json scripts + QE env knobs vs the surfaces that `
      + `run WITHOUT a human typing them ──\n`);
    console.log(`  trigger surfaces: ${instr.surfaces.join(', ')}`);
    console.log(`  (package.json is NOT one — an npm alias is a NAME for an instrument, not a trigger)\n`);
    console.log(`  ${instr.inventory} npm script(s) in the inventory`);
    console.log(`    ${instrBy('triggered').length} triggered · ${instrBy('exempt').length} exempt · `
      + `${instrBy('held').length} held · ${instrOrphan.length} ORPHAN\n`);

    for (const o of instrOrphan) console.log(`    ✗ npm run ${o.name}  — "${o.cmd}" — no trigger anywhere`);
    if (instrOrphan.length) {
      console.log(`\n  An instrument nothing triggers measures nothing. Wire it to the ship path or a`);
      console.log(`  workflow, or add it to INSTRUMENT_STANDALONE / INSTRUMENT_HELD WITH A TRUE REASON.\n`);
    }

    console.log(`  ${instrBy('exempt').length} exempt — a human runs it on purpose, and why:\n`);
    for (const e of instrBy('exempt')) console.log(`    ○ npm run ${e.name}\n       ${e.why}`);

    console.log(`\n  ${instrBy('held').length} HELD — should be triggered, is not yet, and the bar each must clear:\n`);
    for (const h of instrBy('held')) console.log(`    ⏸ npm run ${h.name}\n       ${h.why}\n`);

    for (const t of instrBy('triggered')) console.log(`    ✓ npm run ${t.name}\n       via ${t.triggers.join('; ')}`);

    console.log(`\n  ── QE ENV KNOBS — instruments with no npm alias to hide behind ──\n`);
    for (const e of instr.envRows) {
      if (e.state === 'triggered') console.log(`    ✓ ${e.name}  — set by ${e.setBy.join(', ')}\n       ${e.why}`);
      else if (e.state === 'config') console.log(`    ○ ${e.name}  — configuration, not an instrument\n       ${e.why}`);
      else if (e.state === 'orphan') console.log(`    ✗ ${e.name}  — read by ${e.readers.join(', ')}, SET BY NOTHING\n       ${e.why}`);
      else console.log(`    ✗ ${e.name}  — UNCLASSIFIED knob read by ${e.readers.join(', ')}; add it to`
        + ` ENV_KNOBS with a true reason (instrument, or configuration with a correct default)`);
    }
    console.log('');
  }

  const bad = unwired.length || dupes.length || hookUnwired.length
    || instrOrphan.length || envOrphan.length || envUnclassified.length;
  process.exit(argv.includes('--check') && bad ? 1 : 0);
}
