// tests/unit/instrument-wiring.test.mjs — the generalization of wired-check from MODULES to
// INSTRUMENTS.
//
// THE FAILURE THIS EXISTS TO END. scripts/wired-check.mjs already refuses to ship a module with no
// caller, and it was RIGHT about every question it asked. It simply could not see this one: an
// INSTRUMENT — a measuring device with real exit-code semantics — whose only reference anywhere is
// an npm alias. `scripts/falsify.mjs` IS named in package.json, package.json IS inside CALLER_ROOTS,
// so the module check reported it wired. An alias is a NAME for an instrument, not a TRIGGER for
// it; nobody types `npm run falsify` on a schedule, which is the entire reason it was built.
//
// An independent grader traced ~40% of this project's QE deficit to exactly six such instruments.
//
// ── THE RED-FIRST RUN, VERBATIM (origin/main @ 5464881, 2026-07-27, before any wiring) ───────────
//
// A gate that has never failed has not been proven correct, it has been proven silent (ADR-037 §7),
// so CHECK D was run against the untouched tree FIRST. Its output, copied exactly:
//
//     27 npm script(s) in the inventory
//       12 triggered · 8 exempt · 4 held · 3 ORPHAN
//
//       ✗ npm run qe:ux  — "node scripts/qe/ux-suite.mjs" — no trigger anywhere
//       ✗ npm run eval:gate  — "node scripts/eval-brain.mjs --gate" — no trigger anywhere
//       ✗ npm run falsify  — "node scripts/falsify.mjs" — no trigger anywhere
//
//     ── QE ENV KNOBS — instruments with no npm alias to hide behind ──
//
//       ✗ CAP_QUESTIONS  — read by plugin/test/run-tests.mjs, SET BY NOTHING
//       ✗ REQUIRE_BRAIN  — read by plugin/test/run-tests.mjs, SET BY NOTHING
//       ○ RUVNET_BRAIN_KB  — configuration, not an instrument
//
//     $ node scripts/wired-check.mjs --check ; echo $?
//     1
//
// FIVE of the six, not six. THE SIXTH WAS WORSE THAN ORPHANED — IT WAS UNDECLARED.
// scripts/proactivity-metrics.mjs (ADR-041's recall + false-alarm harness) had no npm alias at all,
// so it was not in the denominator and no census could report it. It was visible only as an
// exemption inside the MODULE check, where "a test is not a caller" is the correct verdict for a
// module and says nothing about whether anything ever MEASURES with it. Declaring it
// (`qe:proactivity`) put it in the census, and the same command then flagged all six:
//
//     28 npm script(s) in the inventory
//       12 triggered · 8 exempt · 4 held · 4 ORPHAN
//
//       ✗ npm run qe:ux  — "node scripts/qe/ux-suite.mjs" — no trigger anywhere
//       ✗ npm run qe:proactivity  — "node scripts/proactivity-metrics.mjs" — no trigger anywhere
//       ✗ npm run eval:gate  — "node scripts/eval-brain.mjs --gate" — no trigger anywhere
//       ✗ npm run falsify  — "node scripts/falsify.mjs" — no trigger anywhere
//
// That asymmetry is the lesson worth keeping: an undeclared instrument is invisible to the census
// that exists to find it, and invisible is strictly worse than unwired, because nothing reports it.
//
// ── THE GATE PROVED ITSELF ON CODE ITS AUTHOR NEVER WROTE ────────────────────────────────────────
//
// origin/main moved three commits during this work (5464881 → 12c1ae2). Rebasing onto it and
// re-running CHECK D flagged a SEVENTH orphan that had landed upstream hours earlier and had
// nothing to do with this change:
//
//       ✗ npm run claims:fix  — "node scripts/claims-verify.mjs --fix" — no trigger anywhere
//
// Nobody was looking for it. That is the difference between a gate and a cleanup: a cleanup fixes
// the six you already know about, a gate catches the seventh while you are busy with the six. It is
// classified in INSTRUMENT_STANDALONE (the writer half of the claims gate, which claims-verify.mjs
// itself insists must stay a human act), not silently exempted.
//
// ── WHAT THIS FILE ASSERTS ───────────────────────────────────────────────────────────────────────
// Every test below is written to FAIL against the tree as it stood this morning, and each guard is
// additionally proven by BREAKING the thing it guards on a synthetic repo and watching it fire — a
// test that cannot fail on broken code is not a test.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { instrumentAudit, invocationPhrase, qeEnvKnobs } from '../../scripts/wired-check.mjs';

const REPO = path.resolve(import.meta.dirname, '..', '..');

let repo;
const w = (rel, body) => {
  const abs = path.join(repo, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, body);
};
/** A minimal fixture repo with all three trigger surfaces present but empty. */
const fixture = ({ scripts = {}, workflow = '', release = '', prePush = '', harness = '' } = {}) => {
  w('package.json', JSON.stringify({ name: 'fx', scripts }, null, 2));
  w('.github/workflows/ci.yml', workflow || 'name: ci\n');
  w('scripts/release.mjs', release || '// ship path\n');
  w('scripts/git-hooks/pre-push', prePush || '#!/bin/sh\n');
  w('plugin/test/run-tests.mjs', harness || 'const x = 1;\n');
};
const stateOf = (res, name) => res.rows.find((r) => r.name === name)?.state;
const envStateOf = (res, name) => res.envRows.find((r) => r.name === name)?.state;
const bare = { standalone: [], held: {}, knobs: {} };

beforeEach(() => {
  repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'instrument-wiring-')));
});
afterEach(() => fs.rmSync(repo, { recursive: true, force: true }));

// ─────────────────────────────────────────────────────────────────────────────────────────────────
describe('THE REAL REPO — no instrument may ship reachable from nothing', () => {
  const res = instrumentAudit({ repo: REPO });

  it('has ZERO orphaned npm instruments (RED on origin/main: qe:ux, qe:proactivity, eval:gate, falsify)', () => {
    const orphans = res.rows.filter((r) => r.state === 'orphan').map((r) => r.name);
    expect(orphans, `orphaned instrument(s): ${orphans.join(', ')}`).toEqual([]);
  });

  it('has ZERO orphaned QE env instruments (RED on origin/main: REQUIRE_BRAIN, CAP_QUESTIONS)', () => {
    const orphans = res.envRows.filter((r) => r.state === 'orphan').map((r) => r.name);
    expect(orphans, `env instrument(s) read but set by nothing: ${orphans.join(', ')}`).toEqual([]);
  });

  it('classifies EVERY QE env knob — an unclassified knob fails rather than being ignored', () => {
    const unknown = res.envRows.filter((r) => r.state === 'unclassified').map((r) => r.name);
    expect(unknown, `add to ENV_KNOBS with a true reason: ${unknown.join(', ')}`).toEqual([]);
  });

  it('names each of the six instruments as reachable, individually', () => {
    // Spelled out one by one so a regression says WHICH instrument went dark, not just "some did".
    for (const n of ['qe:ux', 'qe:proactivity', 'falsify', 'eval:gate']) {
      expect(stateOf(res, n), `${n} must be triggered`).toBe('triggered');
    }
    for (const n of ['REQUIRE_BRAIN', 'CAP_QUESTIONS']) {
      expect(envStateOf(res, n), `${n} must be set by a trigger surface`).toBe('triggered');
    }
  });

  it('every exemption and every HELD entry carries a non-trivial reason (no silent parking)', () => {
    for (const r of res.rows.filter((x) => x.state === 'exempt' || x.state === 'held')) {
      expect(String(r.why || '').length, `${r.name} needs a real reason`).toBeGreaterThan(60);
    }
  });

  it('DENOMINATOR IS DERIVED FROM package.json, never a hand list in the gate', () => {
    // If someone replaced the derived inventory with a literal array, adding a script to
    // package.json would stop changing the census. This asserts the two move together.
    const declared = Object.keys(JSON.parse(fs.readFileSync(path.join(REPO, 'package.json'), 'utf8')).scripts);
    expect(res.rows.map((r) => r.name).sort()).toEqual(declared.sort());
    expect(res.inventory).toBe(declared.length);
  });

  it('package.json is NOT a trigger surface — that mistake is the whole bug', () => {
    expect(res.surfaces).not.toContain('package.json');
    expect(res.surfaces).toContain('scripts/release.mjs');
    expect(res.surfaces.some((s) => s.startsWith('.github/workflows/'))).toBe(true);
    expect(res.surfaces).toContain('scripts/git-hooks/pre-push');
  });
});

// ─────────────────────────────────────────────────────────────────────────────────────────────────
describe('the predicate, proven by breaking what it guards', () => {
  it('FLAGS an instrument that exists only as an npm alias (the exact six-instrument bug)', () => {
    fixture({ scripts: { 'qe:thing': 'node scripts/thing.mjs' } });
    expect(stateOf(instrumentAudit({ repo, ...bare }), 'qe:thing')).toBe('orphan');
  });

  it('an npm alias mentioned ONLY in package.json is still an orphan — package.json cannot wire itself', () => {
    // The module check's CALLER_ROOTS includes package.json, which is why it reported these wired.
    fixture({ scripts: { 'qe:thing': 'node scripts/thing.mjs', helper: 'npm run qe:thing' } });
    // `helper` is itself untriggered, so it cannot confer triggeredness on qe:thing either.
    const res = instrumentAudit({ repo, ...bare });
    expect(stateOf(res, 'qe:thing')).toBe('orphan');
    expect(stateOf(res, 'helper')).toBe('orphan');
  });

  it('accepts a workflow `run: npm run <name>`', () => {
    fixture({ scripts: { 'qe:thing': 'node scripts/thing.mjs' }, workflow: 'jobs:\n  a:\n    steps:\n      - run: npm run qe:thing\n' });
    expect(stateOf(instrumentAudit({ repo, ...bare }), 'qe:thing')).toBe('triggered');
  });

  it('accepts the ship path calling it, including the args-ARRAY form a spawn actually uses', () => {
    // release.mjs writes spawnSync('npm', ['run', 'qe:ux']) — the literal phrase "npm run qe:ux"
    // never appears. The first version of this predicate missed exactly that and reported the
    // freshly-wired instruments as still orphaned. Kept as a regression, because it already fired.
    fixture({ scripts: { 'qe:thing': 'node scripts/thing.mjs' }, release: "spawnSync('npm', ['run', 'qe:thing']);\n" });
    expect(stateOf(instrumentAudit({ repo, ...bare }), 'qe:thing')).toBe('triggered');
  });

  it('accepts a git hook invoking the underlying script directly', () => {
    fixture({ scripts: { 'qe:thing': 'node scripts/thing.mjs' }, prePush: '#!/bin/sh\nnode "$ROOT/scripts/thing.mjs"\n' });
    expect(stateOf(instrumentAudit({ repo, ...bare }), 'qe:thing')).toBe('triggered');
  });

  it('accepts a command-phrase match — ci.yml runs `npx vitest run tests/unit`, not the alias', () => {
    fixture({ scripts: { 'test:unit': 'vitest run tests/unit' }, workflow: '      - run: npx vitest run tests/unit --reporter=dot\n' });
    expect(stateOf(instrumentAudit({ repo, ...bare }), 'test:unit')).toBe('triggered');
  });

  it('a COMMENT mentioning the instrument wires nothing (the v1 module-check bug, one layer up)', () => {
    fixture({ scripts: { 'qe:thing': 'node scripts/thing.mjs' }, release: "// we should really run npm run qe:thing one day\n" });
    expect(stateOf(instrumentAudit({ repo, ...bare }), 'qe:thing')).toBe('orphan');
  });

  it('a prose mention in a workflow comment wires nothing either', () => {
    fixture({ scripts: { 'qe:thing': 'node scripts/thing.mjs' }, workflow: '# npm run qe:thing is a great idea\nname: ci\n' });
    expect(stateOf(instrumentAudit({ repo, ...bare }), 'qe:thing')).toBe('orphan');
  });

  it('does NOT let a prefix collision wire a sibling (qe:thing must not wire qe:thing-extra)', () => {
    fixture({ scripts: { 'qe:thing': 'node a.mjs', 'qe:thing-extra': 'node b.mjs' }, workflow: '      - run: npm run qe:thing\n' });
    const res = instrumentAudit({ repo, ...bare });
    expect(stateOf(res, 'qe:thing')).toBe('triggered');
    expect(stateOf(res, 'qe:thing-extra')).toBe('orphan');
  });

  it('propagates transitively: a TRIGGERED aggregator confers triggeredness on what it runs', () => {
    fixture({
      scripts: { all: 'npm run qe:a && npm run qe:b', 'qe:a': 'node a.mjs', 'qe:b': 'node b.mjs' },
      workflow: '      - run: npm run all\n',
    });
    const res = instrumentAudit({ repo, ...bare });
    expect(stateOf(res, 'qe:a')).toBe('triggered');
    expect(stateOf(res, 'qe:b')).toBe('triggered');
  });
});

// ─────────────────────────────────────────────────────────────────────────────────────────────────
describe('QE env knobs — the instruments with no npm alias to hide behind', () => {
  it('FLAGS a knob the harness reads that no trigger surface ever sets (the REQUIRE_BRAIN bug)', () => {
    fixture({ harness: "if (process.env.REQUIRE_BRAIN === '1') fail();\n" });
    const res = instrumentAudit({ repo, standalone: [], held: {}, knobs: { REQUIRE_BRAIN: { instrument: true, why: 'x' } } });
    expect(envStateOf(res, 'REQUIRE_BRAIN')).toBe('orphan');
  });

  it('accepts a knob set in the ship path', () => {
    fixture({ harness: "process.env.REQUIRE_BRAIN;\n", release: "env: { REQUIRE_BRAIN: '1' }\n" });
    const res = instrumentAudit({ repo, standalone: [], held: {}, knobs: { REQUIRE_BRAIN: { instrument: true, why: 'x' } } });
    expect(envStateOf(res, 'REQUIRE_BRAIN')).toBe('triggered');
  });

  it('accepts a knob set in a workflow env: block', () => {
    fixture({ harness: "process.env.REQUIRE_BRAIN;\n", workflow: 'jobs:\n  a:\n    env:\n      REQUIRE_BRAIN: "1"\n' });
    const res = instrumentAudit({ repo, standalone: [], held: {}, knobs: { REQUIRE_BRAIN: { instrument: true, why: 'x' } } });
    expect(envStateOf(res, 'REQUIRE_BRAIN')).toBe('triggered');
  });

  it('an UNCLASSIFIED knob is reported, never ignored — the next one cannot arrive silently', () => {
    fixture({ harness: 'process.env.SOME_NEW_KNOB;\n' });
    expect(envStateOf(instrumentAudit({ repo, ...bare }), 'SOME_NEW_KNOB')).toBe('unclassified');
  });

  it('a knob classified as configuration needs no trigger', () => {
    fixture({ harness: 'process.env.RUVNET_BRAIN_KB;\n' });
    const res = instrumentAudit({ repo, standalone: [], held: {}, knobs: { RUVNET_BRAIN_KB: { instrument: false, why: 'has a correct default' } } });
    expect(envStateOf(res, 'RUVNET_BRAIN_KB')).toBe('config');
  });

  it('derives knobs by READDIR over the QE surface, not from a list (a new harness file is scanned)', () => {
    fixture({});
    w('scripts/qe/brand-new-probe.mjs', 'const v = process.env.BRAND_NEW_KNOB;\n');
    expect([...qeEnvKnobs(repo).keys()]).toContain('BRAND_NEW_KNOB');
  });

  it('ignores a knob named only inside a comment', () => {
    fixture({ harness: '// process.env.COMMENTED_KNOB is a thought\nconst x = 1;\n' });
    expect([...qeEnvKnobs(repo).keys()]).not.toContain('COMMENTED_KNOB');
  });
});

// ─────────────────────────────────────────────────────────────────────────────────────────────────
describe('invocationPhrase — why a false positive was avoided', () => {
  it('strips flags and runners so the CI form matches the alias form', () => {
    expect(invocationPhrase('vitest run tests/unit --coverage')).toBe('vitest run tests/unit');
    expect(invocationPhrase('node scripts/eval-brain.mjs --gate')).toBe('scripts/eval-brain.mjs');
    expect(invocationPhrase('npx --yes @scope/tool --flag x')).toBe('@scope/tool');
  });

  it('stops at the first shell operator, so a chain cannot claim its tail', () => {
    expect(invocationPhrase('node a.mjs && node b.mjs')).toBe('a.mjs');
  });
});
