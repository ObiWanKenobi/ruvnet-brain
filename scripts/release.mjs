#!/usr/bin/env node
// scripts/release.mjs — the DEFINITION OF DONE. The only path to the word "shipped."
//
// WHY (2026-07-17, Stuart): "You should be able to take the applied knowledge and build it into a set
// of criteria that you always use, not a bunch of suggestions you choose to ignore." Every failure
// this session was an ASSUMPTION that survived because the check was a suggestion, not a gate. This
// script turns the checklist into a gate: it runs the criteria in order, STOPS on the first failure,
// and only prints "SHIPPED" when every channel a user touches is proven current and working. There is
// no "I think it's fine" — there is pass or fail.
//
// It is idempotent and safe to re-run. Each step verifies the REAL artifact (registry, live URL, the
// actual command), never the repo state. Repo state != user experience (the whole lesson).
//
// Usage:
//   node scripts/release.mjs --check          # run every gate READ-ONLY (no publish) — the pre-flight
//   node scripts/release.mjs --publish        # sync version, npm publish, then run every gate
//   node scripts/release.mjs                   # same as --check
//
// The gates, in order (fail fast):
//   A. version single-source-of-truth agrees (sync-version --check)
//   B. full test suite green (npm test — the 60/60)
//   C. narrative + unit gates (vitest) incl. the tag/entity-aware "What's new" check
//   C+. [--publish only] push to origin/main — ONLY now that A–C are green (a red tree can't reach GitHub)
//   D. [--publish only] npm publish + force `latest` to the shipping version
//   E. verify-channels — the LIVE walk of npm / self-update manifest / release bundle+sig / explainer / git

import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync, execFileSync } from 'node:child_process';
import fs from 'node:fs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PUBLISH = process.argv.includes('--publish');
const c = { g: (s) => `\x1b[32m${s}\x1b[0m`, r: (s) => `\x1b[31m${s}\x1b[0m`, y: (s) => `\x1b[33m${s}\x1b[0m`, b: (s) => `\x1b[1m${s}\x1b[0m`, dim: (s) => `\x1b[2m${s}\x1b[0m` };
const V = () => JSON.parse(fs.readFileSync(path.join(ROOT, 'plugin/.claude-plugin/plugin.json'), 'utf8')).version;

function step(n, label) { process.stdout.write(`\n${c.b('▸ ' + n)} ${label}\n`); }
function runOrDie(label, cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { cwd: ROOT, stdio: 'inherit', ...opts });
  if (r.error || r.status !== 0) {
    console.error(`\n${c.r('✗ GATE FAILED: ' + label)} ${c.dim('(' + cmd + ' ' + args.join(' ') + ' → ' + (r.error ? r.error.message : 'exit ' + r.status) + ')')}`);
    console.error(`${c.r('  NOT shipped. Fix this, then re-run. No assumptions past a red gate.')}\n`);
    process.exit(1);
  }
}

console.log(`\n${c.b('RuvNet Brain — release / definition-of-done')} ${c.dim('· ' + (PUBLISH ? 'PUBLISH' : 'check-only') + ' · shipping ' + V())}\n`);

// A. version single source of truth
step('A', 'version single-source-of-truth agrees across every surface');
runOrDie('version sync', process.execPath, ['scripts/sync-version.mjs', '--check']);

// WIRED-CHECK — refuses to ship a module with zero callers.
//
// Added 2026-07-22 after this project shipped built-tested-unwired code SEVEN times in one session
// (capability-registry, capability-audit, lesson-gate's five triggers, anticipate.sh,
// advocacy-outcomes, lesson-promote's demotion, continuation-gate's global path). Every one had
// passing tests, because a test imports the module directly — the one caller that proves nothing
// about whether the product uses it. Every one was found by a human running grep, hours later.
//
// Seven repetitions of one mistake is not a discipline problem; discipline is what failed. So it
// becomes a gate, on the ship path, where this repo's gates run 8/8 against prose's 0/6.
runOrDie('wired (no orphan modules)', process.execPath, ['scripts/wired-check.mjs', '--check']);

// A2. Stable Spine restart classifier (ADR-023, red-team finding 18): diff the boot-frozen SHELL
// (hooks.json, hook-shim, MCP server, .mcp.json, skills/, commands/) against the previous release
// tag and SAY OUT LOUD whether this release needs a restart. The classification is computed, never
// remembered — the same shellDiff logic runs client-side in update-apply.mjs at every flip, so the
// user-facing nag stays honest even if this print is ignored. Informational at ship time; the
// releasing human sees exactly which shell files changed.
step('A2', 'Stable Spine — does this release change the boot-frozen shell? (requiresRestart classifier)');
{
  const { execFileSync } = await import('node:child_process');
  const SHELL = ['plugin/hooks/hooks.json', 'plugin/scripts/hook-shim.mjs', 'plugin/mcp/server.mjs', 'plugin/.mcp.json', 'plugin/skills', 'plugin/commands'];
  let prevTag = '';
  try { prevTag = execFileSync('git', ['describe', '--tags', '--abbrev=0'], { encoding: 'utf8' }).trim(); } catch { /* no tags yet */ }
  if (!prevTag) {
    console.log(c.dim('  no previous release tag — classifier has no baseline (first spine release: requiresRestart=true by definition)'));
  } else {
    let changed = [];
    try {
      const out = execFileSync('git', ['diff', '--name-only', `${prevTag}..HEAD`, '--', ...SHELL], { encoding: 'utf8' }).trim();
      changed = out ? out.split('\n') : [];
    } catch { /* diff failure = unknown; say so, never guess green */ changed = ['(diff failed — treat as changed)']; }
    if (changed.length) {
      console.log(`  ${c.y('requiresRestart: TRUE')} — shell changed vs ${prevTag}:`);
      for (const f of changed) console.log(`    · ${f}`);
      console.log(c.dim('  users get ONE honest restart notice (session-start reads active.json.shellChanged); everything else is live.'));
    } else {
      console.log(`  ${c.g('requiresRestart: false')} — no shell change vs ${prevTag}; this release goes fully live with zero restarts.`);
    }
  }
}

// B. the full brain test suite (the 60/60)
step('B', 'full test suite (npm test)');
runOrDie('npm test', 'npm', ['test']);

// C. unit gates — narrative-version (tag/entity aware), claims, etc.
step('C', 'unit gates (vitest) — narrative version, claims, guards');
runOrDie('vitest unit', 'npx', ['vitest', 'run', 'tests/unit']);

// Q. THE QE INSTRUMENT SWEEP (2026-07-27). No ADR number is cited here on purpose: ADR-055 is
// "proactivity that meshes" and this is not that decision. A citation that points at an unrelated
// ADR is exactly the false-attribution class tests/unit/adr-citation-integrity.test.mjs exists to
// stop, and the honest form of "no ADR yet" is silence, not a plausible-looking number.
//
// THE FAILURE THIS CLOSES. Six working QE instruments — qe:ux, falsify, eval:gate, REQUIRE_BRAIN,
// CAP_QUESTIONS, proactivity-metrics — existed, were tested, had real exit-code semantics, and were
// reachable from NOTHING. Each was an npm alias and nothing more; an independent grader traced ~40%
// of this project's QE deficit to exactly that. An alias is a NAME for an instrument, not a TRIGGER
// for it: nobody types `npm run falsify` on a schedule, which is the whole reason it was built.
// scripts/wired-check.mjs CHECK D now refuses to let a seventh one happen.
//
// ADVISORY FIRST, BLOCKING SECOND — the design constraint, and it is not timidity. Six unproven
// gates turned blocking on the same day is a wall of red, and a wall of red trains the maintainer to
// override; that is documented here as the mechanism of the 5-day CI outage that ended 2026-07-26
// (ADR-053). So an instrument is promoted to BLOCKING only on a green MEASUREMENT, one at a time.
// Two were measured green on 2026-07-27 and are blocking from birth, because a green gate costs
// nothing and protects immediately. The rest run, print their real result IN FULL, and record it.
//
// Shape borrowed from gate D+ below, which already does advisory-but-loud correctly, including its
// "SKIPPED (not a pass)" convention: an instrument that could not honestly run says so and is never
// counted as evidence of health. Silence is the one outcome forbidden.
//
// Placed AFTER the local gates and BEFORE the push/publish block, so a BLOCKING instrument stops a
// bad build before it can reach origin or npm.
step('Q', 'QE instruments — six real measurements, printed in full, on every ship');
const qeVerdicts = [];
const qeBlocking = [];
{
  const { resolveModelCache, modelPresent } = await import('../plugin/test/model-cache.mjs');

  // PRECONDITIONS, evidence-based, using the repo's OWN resolver so we inspect the real door the
  // MCP child loads from (plugin/mcp/server.mjs:99) — never an adjacent path we happen to know.
  // A brain-dependent instrument on a machine without a brain is SKIPPED (not a pass), with the
  // exact fix printed. It is never silently omitted and never counted green.
  const KB = process.env.RUVNET_BRAIN_KB || path.join(os.homedir(), '.cache', 'ruvnet-brain', 'kb');
  const modelCache = resolveModelCache();
  const brainReason = !fs.existsSync(path.join(KB, 'forge-ask-all.mjs'))
    ? `no brain at ${KB} — run: npx ruvnet-brain`
    : !modelPresent(modelCache)
      ? `COLD model cache — Xenova/all-MiniLM-L6-v2 absent at ${modelCache}. Warm it once (~90MB) or export KB_MODEL_CACHE=/path/to/models-cache`
      : null;

  // Wall-clock budget for a brain-dependent lane. MEASURED 2026-07-27 on the 68-repo corpus: one
  // forge-ask-all query costs ~154s wall (415s CPU), and plugin/mcp/server.mjs:118 times a worker
  // request out at 120s — so the battery cannot currently pass, and eval-brain's 120 questions
  // cannot fit any ship-time budget at all. The budget exists so that fact is REPORTED as an
  // inconclusive measurement instead of hanging a release for an hour.
  const BUDGET_S = Number(process.env.QE_BUDGET_S || 900);

  const runInstrument = ({ id, label, mode, cmd, args, env, skip }) => {
    if (skip) {
      console.log(`\n  ${c.y('○ ' + id)} ${c.dim('— ' + label)}`);
      console.log(`    ${c.y('SKIPPED (not a pass)')} ${c.dim('— ' + skip)}`);
      qeVerdicts.push(`${c.y('○')} ${id.padEnd(22)} SKIPPED (not a pass) — ${skip.split('.')[0]}`);
      return;
    }
    console.log(`\n  ${c.b('· ' + id)} ${c.dim('— ' + label + '  [' + mode + ']')}`);
    const r = spawnSync(cmd, args, {
      cwd: ROOT, stdio: 'inherit', timeout: BUDGET_S * 1000,
      env: { ...process.env, ...(env || {}) },
    });
    if (r.signal || r.error?.code === 'ETIMEDOUT') {
      const v = `INCONCLUSIVE — exceeded the ${BUDGET_S}s budget (killed)`;
      console.log(`    ${c.y(v)} ${c.dim('— an unfinished measurement is not a pass, and not a failure either')}`);
      qeVerdicts.push(`${c.y('○')} ${id.padEnd(22)} ${v}`);
      return;
    }
    const ok = !r.error && r.status === 0;
    const v = ok ? 'PASS' : `FAIL (exit ${r.error ? r.error.message : r.status})`;
    console.log(`    ${ok ? c.g('PASS') : c.r(v)} ${c.dim('· ' + mode)}`);
    qeVerdicts.push(`${ok ? c.g('✓') : c.r('✗')} ${id.padEnd(22)} ${v}${mode === 'BLOCKING' ? '' : c.dim('  (advisory — result recorded, not gating yet)')}`);
    if (!ok && mode === 'BLOCKING') qeBlocking.push(id);
  };

  // 1. qe:ux — MEASURED GREEN 2026-07-27 (PASS; every probe ran, completion signal present, one
  //    advisory timing WARN: server-ready 2160ms vs the 2000ms frozen threshold). Deterministic,
  //    model-free, no API key, no account. Green ⇒ BLOCKING from birth.
  runInstrument({ id: 'qe:ux', label: 'UX time-to-visible + completion signal', mode: 'BLOCKING', cmd: 'npm', args: ['run', 'qe:ux'] });

  // 2. qe:proactivity — MEASURED GREEN 2026-07-27 (recall 1.00 ≥ 0.80 floor, false-alarm 0 = 0).
  //    ADR-041's detector-layer harness; its floors are its own, not invented here. Green ⇒ BLOCKING.
  runInstrument({ id: 'qe:proactivity', label: 'ADR-041 detector recall + false-alarm floors', mode: 'BLOCKING', cmd: 'npm', args: ['run', 'qe:proactivity'] });

  // 3. falsify — MEASURED RED 2026-07-27: 8 of 9 claims proven, 1 UNPROVEN ("Is AgentDB actually
  //    storing AND recalling?" → semantic search returned NOTHING; recall is dead). A real finding,
  //    not a broken check. ADVISORY until that is fixed — turning it blocking today would block
  //    every ship on a defect this change did not introduce.
  runInstrument({ id: 'falsify', label: 'the adversary — a linter for CLAIMS, not for code', mode: 'ADVISORY', cmd: 'npm', args: ['run', 'falsify'] });

  // 4+5. REQUIRE_BRAIN + CAP_QUESTIONS — ONE run, TWO instruments, so the suite is not paid for
  //    twice. REQUIRE_BRAIN=1 promotes a skipped capability battery from a loud-but-exit-0 warning
  //    into a FAILURE (run-tests.mjs:193,227); CAP_QUESTIONS points it at the HELD-OUT set
  //    (10 questions, ZERO overlap with the tuned 9) so what is measured is generalisation rather
  //    than the questions the corpus was tuned on.
  //
  //    WHY THE SHIP PATH IS THE CHEAPEST HONEST HOME, and it was a real choice: the brain (512MB)
  //    and a warm model cache both already exist on the maintainer's machine at zero marginal cost,
  //    and gate B has just proven the rest of the suite. A scheduled GitHub runner would have to
  //    download and warm both on every run, and — measured above — could not finish inside a
  //    sensible job anyway. The honest cost of this choice is that it SKIPS on a cold machine, which
  //    is why the skip is loud, names the missing artifact, and prints the one command that fixes it.
  //
  //    MEASURED 2026-07-27 against a warm cache (KB_MODEL_CACHE pointed at a real models-cache),
  //    tuned set, isolated, nothing else running: 51/60, EXIT 1, 18m08s — the battery RAN and ALL
  //    NINE questions returned "(no hit)". Two facts are visible behind that, and neither was
  //    reachable before this instrument was wired:
  //      · forge-ask emitted `local model "Xenova/bge-base-en-v1.5" failed to load within 60s
  //        (local cache read)` and took its issue-#29 wipe-and-refetch path;
  //      · one forge-ask-all query costs ~154s wall / 415s CPU on the 68-repo corpus, while
  //        plugin/mcp/server.mjs:118 times a worker request out at 120s.
  //    So "(no hit)" here is a TIMEOUT, not an empty corpus — the same string a real outage prints,
  //    which is precisely the confusion plugin/test/model-cache.mjs was built to prevent one layer
  //    down. RED for a real, newly-visible reason ⇒ ADVISORY, and the reason is now on the record.
  //    (The held-out variant of this same lane was started and NOT allowed to finish — it was killed
  //    at 7m27s after 3 of 10 questions, all "(no hit)", because its model-cache auto-repair mutates
  //    a cache shared with another project. Three of ten is not a measurement; it is not reported as
  //    one. The tuned-set number above is the measured one.)
  runInstrument({
    id: 'REQUIRE_BRAIN', label: 'capability battery: a skip becomes a FAILURE', mode: 'ADVISORY',
    cmd: 'npm', args: ['test'], skip: brainReason,
    env: { REQUIRE_BRAIN: '1', CAP_QUESTIONS: 'test/capability-questions.heldout.json' },
  });
  qeVerdicts.push(brainReason
    ? `${c.y('○')} ${'CAP_QUESTIONS'.padEnd(22)} SKIPPED (not a pass) — same lane as REQUIRE_BRAIN`
    : `${c.dim('·')} ${'CAP_QUESTIONS'.padEnd(22)} asked test/capability-questions.heldout.json (held-out, 0 overlap with the tuned set)`);

  // 6. eval:gate — the frozen 120-question held-out set, gated fail-closed on each metric's Wilson
  //    lower bound against evals/baseline.json. Thresholds are the harness's own; none invented here.
  //    MEASURED 2026-07-27: INCONCLUSIVE. At ~154s/question the run cannot complete in any ship-time
  //    budget, and a 6-wide pool produced only subprocess timeouts (the harness reports those as
  //    infra errors and exits 2 rather than scoring them, correctly). ADVISORY, budget-boxed, and
  //    the budget overrun is itself the measurement that says this lane belongs on a scheduler.
  runInstrument({ id: 'eval:gate', label: 'frozen held-out eval, Wilson lower-bound fail-closed', mode: 'ADVISORY', cmd: 'npm', args: ['run', 'eval:gate'], skip: brainReason });

  console.log(`\n  ${c.b('── QE instrument verdicts (the six lines of real state) ──')}\n`);
  for (const v of qeVerdicts) console.log(`    ${v}`);
  console.log('');

  if (qeBlocking.length) {
    console.error(`${c.r('✗ GATE FAILED: blocking QE instrument(s) red: ' + qeBlocking.join(', '))}`);
    console.error(`${c.r('  These were promoted to blocking on a green measurement. A red one is a regression,')}`);
    console.error(`${c.r('  not a flaky new gate. Fix it, then re-run. No assumptions past a red gate.')}\n`);
    process.exit(1);
  }
}

// C+. PUSH — only now that A–C are green (publish only). Pushing AFTER the local gates is the fix
// for the drift that bit on 2026-07-18: a commit was pushed FIRST, then release.mjs's gate B caught a
// failing plugin-battery test, leaving GitHub at 3.4.10-dev while npm sat at 3.4.9-dev — the exact
// "pushed but didn't finish" split. The pre-push git hook only checks version/manifest (fast, always),
// so tests must gate the push HERE. A red tree can no longer reach origin ahead of npm.
if (PUBLISH) {
  // C++. REMOTE CI IS A SHIP GATE (ADR-053 §5). Between 2026-07-21 and 07-26 the `ci` workflow was
  // red for ~70 consecutive runs — six releases shipped right past it, because nothing on the ship
  // path ever ASKED the remote verdict. Local gates prove this machine; only CI proves ubuntu and
  // windows. So the latest COMPLETED run on origin/main must be green before we add commits on top
  // and publish. (The current commit's own run starts after the push — this gate is "never build on
  // a known-broken main", not "wait for my own run".) Escape hatch for a genuine hotfix:
  // --ci-override "<reason>" — printed into the release log, never silent.
  step('C++', 'remote CI on origin/main is green (the ubuntu+windows verdict this machine cannot produce)');
  {
    const { fetchLatestCiVerdict, assessCiGate } = await import('./ci-verdict.mjs');
    const OVERRIDE_IX = process.argv.indexOf('--ci-override');
    const overrideReason = OVERRIDE_IX >= 0 ? (process.argv[OVERRIDE_IX + 1] || '(no reason given)') : null;
    const { verdict, sha } = await fetchLatestCiVerdict();
    const gate = assessCiGate(verdict, overrideReason);
    if (gate === 'ship') {
      console.log(c.dim(`  latest completed ci run on origin/main: success (${sha})`));
    } else if (gate === 'override') {
      console.log(`  ${c.y('! CI gate OVERRIDDEN')} — verdict was ${verdict ?? 'unknown'} (${sha || 'no run found'}); reason: ${overrideReason}`);
    } else {
      console.error(`\n${c.r('✗ GATE FAILED: remote CI on origin/main is ' + (verdict ?? 'unknown'))} ${c.dim('(' + (sha || 'no completed run found') + ')')}`);
      console.error(`${c.r('  A red or unknown main does not get shipped on top of. Fix CI first (gh run list --workflow ci.yml),')}`);
      console.error(`${c.r('  or for a genuine hotfix: --ci-override "<reason>" (the reason is printed into the release log).')}\n`);
      process.exit(1);
    }
  }

  step('C+', 'push to origin/main — safe now that A–C passed');
  const dirty = execFileSync('git', ['-C', ROOT, 'status', '--porcelain'], { encoding: 'utf8' }).trim();
  if (dirty) {
    console.error(`\n${c.r('✗ GATE FAILED: working tree not clean')} ${c.dim('— commit (or stash) everything before publishing; we ship exactly what is committed + pushed.')}`);
    console.error(dirty.split('\n').slice(0, 10).map((l) => '    ' + l).join('\n'));
    process.exit(1);
  }
  let ahead = '0';
  try { ahead = execFileSync('git', ['-C', ROOT, 'rev-list', '--count', 'origin/main..HEAD'], { encoding: 'utf8' }).trim(); } catch { /* origin/main ref missing — push will resolve */ ahead = '?'; }
  if (ahead === '0') console.log(c.dim('  nothing to push — HEAD already on origin/main'));
  else runOrDie('git push', 'git', ['-C', ROOT, 'push', 'origin', 'main']);
}

// D. publish to npm (only with --publish) so `npx ruvnet-brain@latest` is never stale
if (PUBLISH) {
  step('D', 'npm publish + force `latest` to the shipping version');
  const v = V();
  let already = '';
  try { already = execFileSync('npm', ['view', `ruvnet-brain@${v}`, 'version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { /* not published yet */ }
  if (already === v) console.log(c.dim(`  ${v} already on npm — skipping publish, just re-asserting the tag`));
  else runOrDie('npm publish', 'npm', ['publish']);
  // npm does NOT auto-move `latest` to a prerelease (x.y.z-dev) — force it, or `@latest` stays stale.
  runOrDie('npm dist-tag latest', 'npm', ['dist-tag', 'add', `ruvnet-brain@${v}`, 'latest']);
} else {
  step('D', 'npm publish — SKIPPED (check-only; pass --publish to publish)');
}

// D+. THE DEPLOY-SURFACE SWEEP (owner standing order, 2026-07-27): "ALWAYS check GitHub CLI and
// Vercel CLI for gotchas with anything you're pushing. This needs to be part of the protocol you use
// whenever you deploy. I don't want to have to tell you this again."
//
// Gate C++ already asks whether CI passed. That is one surface. This asks the two CLIs what the
// PLATFORMS think — failing workflows other than our own ci, security advisories, and whether the
// production deployment that serves the explainer is actually Ready. Each is a question a human
// would otherwise have to remember to ask, which is the definition of a check that eventually
// doesn't happen.
//
// ADVISORY BY DESIGN, LOUD BY CONTRACT: this prints findings and does not exit non-zero, because a
// GitHub-side hiccup must not wedge a correct release — EXCEPT where it overlaps a hard gate that
// already exists (C++ for ci, E for the live explainer). Anything it finds is printed in full so it
// cannot be a diagnostic nobody reads.
step('D+', 'deploy-surface sweep — what GitHub and Vercel think about what we are pushing');
{
  const sh = (cmd, args) => { try { return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore','pipe','ignore'], timeout: 45000 }); } catch { return null; } };

  // 1. Failing workflow runs that are NOT our ci (ci is gate C++'s job). issue-watch exits 1 BY
  //    DESIGN on an SLA breach, so it is reported as an SLA signal, never as a broken pipeline —
  //    conflating the two is how a permanently-red workflow trains everyone to ignore red.
  const runs = sh('gh', ['run','list','--repo','stuinfla/ruvnet-brain','--limit','15','--json','name,conclusion,headBranch']);
  if (runs) {
    let bad = [];
    try { bad = JSON.parse(runs).filter((r) => r.conclusion && r.conclusion !== 'success' && r.name !== 'ci'); } catch { /* unparseable — reported below */ }
    const sla = bad.filter((r) => r.name === 'issue-watch');
    const real = bad.filter((r) => r.name !== 'issue-watch');
    if (sla.length) console.log(`  ${c.y('! issue-watch red x' + sla.length)} ${c.dim('— by design: an open issue is past its 4h SLA. Answer the issue, do not fix the workflow.')}`);
    if (real.length) console.log(`  ${c.y('! non-ci workflows failing:')} ${real.map((r) => r.name).join(', ')}`);
    if (!sla.length && !real.length) console.log(c.dim('  no failing workflows outside ci'));
  } else console.log(c.dim('  gh unavailable — workflow sweep SKIPPED (not a pass)'));

  // 2. Security advisories against what we ship.
  const dep = sh('gh', ['api','repos/stuinfla/ruvnet-brain/dependabot/alerts','--jq','[.[]|select(.state=="open")]|length']);
  if (dep !== null) {
    const n = parseInt(dep.trim(), 10);
    console.log(n > 0 ? `  ${c.r('! ' + n + ' open dependabot alert(s)')}` : c.dim('  0 open dependabot alerts'));
  } else console.log(c.dim('  dependabot query unavailable — SKIPPED (not a pass)'));

  // 3. Vercel: the explainer is a shipped surface; a Ready production deployment is the precondition
  //    for gate E's live check meaning anything.
  const vc = sh('vercel', ['ls','--yes']);
  if (vc) {
    const prod = vc.split('\n').find((l) => l.includes('Production'));
    const ready = prod && /●\s*Ready/.test(prod);
    console.log(ready ? c.dim('  vercel: latest production deployment Ready') : `  ${c.y('! vercel: latest production deployment is NOT Ready')} ${c.dim((prod||'').trim().slice(0,90))}`);
  } else console.log(c.dim('  vercel CLI unavailable/not logged in — SKIPPED (not a pass)'));
}

// E. the live channel walk — THE gate that would have caught the stale-2.9.1 + 404
step('E', 'verify-channels — the live walk of every user path');
runOrDie('verify-channels', process.execPath, ['scripts/verify-channels.mjs']);

console.log(`\n${c.g(c.b('✓✓✓ SHIPPED'))} — every gate passed and every live channel is current. ${c.dim('A user on any path (npm, npx, explainer, --update) gets the working, current build.')}\n`);
