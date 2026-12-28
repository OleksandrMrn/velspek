// Tests of the check the kit installs: node --test test/check.test.mjs

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { check } from '../template/docs/specs/_tools/check.mjs';

const KIT = resolve(dirname(fileURLToPath(import.meta.url)), '../template');
const SPEC = 'docs/specs/ABC-123-limit_login_attempts.md';
// The fixtures with LF line endings, as check.mjs reads them, whatever a checkout made of them.
const fixture = (path) => readFileSync(join(KIT, path), 'utf8').replace(/\r\n/g, '\n');
const EXAMPLE = fixture('docs/specs/_example/ABC-123-limit_login_attempts.md');
const INVESTIGATION = fixture('docs/investigations/_template/investigation.md');

// The problems of a copy of the kit's docs with `files` added.
function problems(files) {
  const root = mkdtempSync(join(tmpdir(), 'kit-check-'));
  try {
    cpSync(join(KIT, 'docs'), join(root, 'docs'), { recursive: true });
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    }
    return check(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

// `text` with each `from`, a string or a pattern, replaced by its `to`; a `from` that is absent fails the test.
function edit(text, ...pairs) {
  for (const [from, to] of pairs) {
    assert.ok(typeof from === 'string' ? text.includes(from) : text.search(from) >= 0, `the text has no '${from}'`);
    text = text.replace(from, to);
  }
  return text;
}

const spec = (...pairs) => problems({ [SPEC]: edit(EXAMPLE, ...pairs) });

function reports(found, fragment) {
  assert.ok(found.some((problem) => problem.includes(fragment)), `no problem with '${fragment}' in ${JSON.stringify(found)}`);
}

const adr = (id, status, supersedes = '') => `---\nid: ${id}\ntitle: A decision\nstatus: ${status}\ndate: 2026-10-01\nsupersedes: ${supersedes}\n---\n\n# ADR-${id}: A decision\n`;

function investigation(...pairs) {
  return edit(INVESTIGATION, ['slug: <slug>', 'slug: shop'], ...pairs);
}

// The template turned into a ready investigation: its placeholders and ellipses filled in.
const READY = [
  ['status: draft', 'status: ready'],
  ['date:', 'date: 2026-10-02'],
  [/\| open \|/g, '| covered |'],
  ['- D1 (<date>).', '- D1 (2026-10-01).'],
  [/<[^<>\n]+>/g, 'filled'],
  [/…/g, 'filled'],
];

test('the kit as shipped has no problems', () => {
  assert.deepEqual(check(KIT), []);
});

test('a spec through its lifecycle has no problems', () => {
  const requirementsOnly = edit(EXAMPLE.slice(0, EXAMPLE.indexOf('## Constraints')), ['status: implemented', 'status: draft'], ['approved_by: R. Reviewer', 'approved_by:'], ['date: 2026-10-05', 'date:']);
  assert.deepEqual(problems({ [SPEC]: requirementsOnly }), []);
  assert.deepEqual(spec(['status: implemented', 'status: approved'], ['- [x] T3', '- [ ] T3'], ['- [x] T4', '- [ ] T4'], ['Checked: R. Reviewer, 2026-10-07', 'Checked:']), []);
  assert.deepEqual(spec(), []);
  assert.deepEqual(spec(['status: implemented', 'status: approved'], ['- [x] T2', '- [ ] T2'], ['Checked: R. Reviewer, 2026-10-08', 'Checked:']), []);
});

test('front matter follows the template', () => {
  reports(spec(['status: implemented', 'status: done']), "status 'done' is not one of");
  reports(spec(['approved_by: R. Reviewer\n', '']), 'front matter keys');
  reports(spec(['status: implemented', 'status: "implemented"']), 'is quoted');
  reports(spec(['title: Limit', '  title: Limit']), "is not 'key: value'");
  reports(problems({ [SPEC]: EXAMPLE.replace('---\n', '') }), 'no front matter');
});

test('CRLF line endings change nothing', () => {
  const crlf = (text) => text.replace(/\n/g, '\r\n');
  const folder = 'docs/investigations/shop';
  assert.deepEqual(problems({ [SPEC]: crlf(EXAMPLE), [`${folder}/investigation.md`]: crlf(investigation(...READY)), [`${folder}/roadmap.md`]: '- S1. Check the payment API.\r\n' }), []);
});

test('a front matter key is given once', () => {
  reports(spec(['approved_by:', 'status: draft\napproved_by:']), 'front matter key status is given twice');
});

test('a spec is named after its ticket, one per ticket', () => {
  reports(spec(['ticket: ABC-123', 'ticket: ABC-999']), "the file name must be 'ABC-999-<slug>.md'");
  reports(problems({ [SPEC]: EXAMPLE, 'docs/specs/ABC-123-again.md': EXAMPLE }), 'ticket ABC-123 has several specs');
});

test('approval needs a name, a date and tasks', () => {
  reports(spec(['approved_by: R. Reviewer', 'approved_by:']), 'needs approved_by and date');
  reports(spec(['date: 2026-10-05', 'date: October']), 'needs approved_by and date');
  reports(problems({ [SPEC]: edit(EXAMPLE.slice(0, EXAMPLE.indexOf('## Tasks')), ['status: implemented', 'status: approved']) }), 'needs tasks');
});

test('tasks and sessions are numbered in order, every task in a session', () => {
  reports(spec(['- [x] T3', '- [x] T5']), 'the tasks must be T1, T2, … in order');
  reports(spec(['### S2:', '### S3:']), 'the sessions must be S1, S2, … in order');
  reports(spec(['### S1:', '#### S1:']), 'T1 is in no session');
  reports(spec(['- [x] T3', '- T3'], ['- [x] T4', '- T4']), 'S2 has no task');
});

test('a checkbox under Tasks is a task', () => {
  reports(spec(['- [x] T4', '- [ ] t4']), "'- [ ] t4 (R1, R5): events");
  reports(spec(['- [x] T4', '- [X] T4']), "is not a task like '- [ ] T1 (R1): <task>'");
  reports(spec(['- [x] T4', '- [x] Task 4']), 'is not a task like');
  assert.deepEqual(spec(['- Check: the checks of R1', '  - [ ] a step of the person\n- Check: the checks of R1']), []);
});

test("a session has one 'Check' and one 'Checked', filled only when its tasks are ticked", () => {
  reports(spec(['- Check: `npm test', '- Note: `npm test']), "S1 needs exactly one 'Check' line");
  reports(spec(['- Checked: R. Reviewer, 2026-10-07', '']), "S2 needs exactly one 'Checked' line");
  reports(spec(['Checked: R. Reviewer, 2026-10-07', 'Checked: yes']), "'Checked' of S2 must be");
  reports(spec(['status: implemented', 'status: approved'], ['- [x] T4', '- [ ] T4']), 'S2 is checked but has an unticked task');
});

test('an implemented spec has every task ticked and a log entry', () => {
  reports(spec(['- [x] T4', '- [ ] T4']), 'implemented but has unticked tasks');
  reports(problems({ [SPEC]: EXAMPLE.slice(0, EXAMPLE.indexOf('## Log')) }), "'Log' has no entry");
});

test('ADRs are numbered files whose ids and supersedes match', () => {
  assert.deepEqual(problems({ 'docs/adr/0001-old.md': adr('0001', 'superseded'), 'docs/adr/0002-new.md': adr('0002', 'accepted', '0001') }), []);
  reports(problems({ 'docs/adr/first.md': adr('0001', 'accepted') }), "the name must be '0001-<slug>.md'");
  reports(problems({ 'docs/adr/0001-a.md': adr('0002', 'accepted') }), 'differs from the number in the file name');
  reports(problems({ 'docs/adr/0001-a.md': adr('0001', 'final') }), "status 'final' is not one of");
  reports(problems({ 'docs/adr/0001-a.md': adr('0001', 'accepted'), 'docs/adr/0001-b.md': adr('0001', 'accepted') }), 'number 0001 is also used');
  reports(problems({ 'docs/adr/0002-new.md': adr('0002', 'accepted', '0001') }), "supersedes '0001', which does not exist");
  reports(problems({ 'docs/adr/0001-old.md': adr('0001', 'accepted'), 'docs/adr/0002-new.md': adr('0002', 'accepted', '0001') }), 'its status must be superseded');
});

test('a document in docs/adr without the front matter of an ADR is history: not checked, its number taken', () => {
  const nygard = '# 1. Record architecture decisions\n\nDate: 2019-03-01\n\n## Status\n\nAccepted\n';
  const madr = '---\nstatus: accepted\ndate: 2021-06-01\ndeciders: the team\n---\n\n# Use PostgreSQL\n';
  assert.deepEqual(problems({ 'docs/adr/0001-record-architecture-decisions.md': nygard, 'docs/adr/0002-use-postgresql.md': madr, 'docs/adr/notes.md': 'Notes.\n' }), []);
  assert.deepEqual(problems({ 'docs/adr/0001-old.md': nygard, 'docs/adr/0002-new.md': adr('0002', 'accepted', '0001') }), []);
  assert.deepEqual(problems({ 'docs/adr/0001-first.md': nygard, 'docs/adr/0001-second.md': madr }), []);
  for (const [history, own] of [['0001-a.md', '0001-b.md'], ['0001-b.md', '0001-a.md']]) {
    assert.deepEqual(problems({ [`docs/adr/${history}`]: nygard, [`docs/adr/${own}`]: adr('0001', 'accepted') }), [`docs/adr/${own}: number 0001 is also used by docs/adr/${history}`]);
  }
  // An ADR of the kit stays one when its front matter is damaged, and is reported.
  reports(problems({ 'docs/adr/0001-a.md': adr('0001', 'accepted').replace('\n---\n\n# ADR', '\n\n# ADR') }), '0001-a.md: no front matter');
  reports(problems({ 'docs/adr/0001-a.md': adr('0001', 'accepted').replace('title: A decision\n', '') }), '0001-a.md: front matter keys');
  reports(problems({ 'docs/adr/0001-a.md': adr('0001', 'accepted').replace(/\n/g, '\r\n').replace('status: accepted', 'status: final') }), "status 'final' is not one of");
});

test('an investigation matches its folder and is ready only when complete', () => {
  const folder = 'docs/investigations/shop';
  const roadmap = '---\nslug: shop\ninvestigation: ./investigation.md\n---\n\n- S1. Check the payment API.\n';
  assert.deepEqual(problems({ [`${folder}/investigation.md`]: investigation() }), []);
  assert.deepEqual(problems({ [`${folder}/investigation.md`]: investigation(...READY), [`${folder}/roadmap.md`]: roadmap }), []);
  reports(problems({ 'docs/investigations/other/investigation.md': investigation() }), "differs from the folder name 'other'");
  reports(problems({ [`${folder}/investigation.md`]: investigation(...READY) }), 'roadmap.md has no step');
  const open = problems({ [`${folder}/investigation.md`]: investigation(READY[0]), [`${folder}/roadmap.md`]: roadmap });
  reports(open, 'needs date');
  reports(open, "'Coverage' has an open area");
  reports(open, "'Decisions' has no entry");
  reports(problems({ [`${folder}/investigation.md`]: investigation(...READY.slice(0, -1)) }), "line 52 is the template's '- Options: a) …; b) …', not filled in");
  reports(problems({ [`${folder}/investigation.md`]: investigation(...READY.slice(0, -2)) }), 'line 3 keeps the template\'s <short title>');
  reports(problems({ [`${folder}/investigation.md`]: investigation(...READY), [`${folder}/roadmap.md`]: '- S1. Done.\n- S2. ….\n' }), "roadmap.md: line 2 is the template's '- S2. ….', not filled in");
  const template = fixture('docs/investigations/_template/roadmap.md').replace('slug: <slug>', 'slug: shop');
  reports(problems({ [`${folder}/investigation.md`]: investigation(...READY), [`${folder}/roadmap.md`]: template }), 'keeps the template\'s <what is done>');
  assert.deepEqual(problems({ [`${folder}/investigation.md`]: investigation(...READY), [`${folder}/roadmap.md`]: '- S1. Run `deploy <name>` on staging.\n' }), []);
});

test('dates are dates the calendar has', () => {
  reports(spec(['date: 2026-10-05', 'date: 2026-13-84']), 'needs approved_by and date');
  reports(spec(['date: 2026-10-05', 'date: 2026-02-30']), 'needs approved_by and date');
  reports(spec(['Checked: R. Reviewer, 2026-10-07', 'Checked: R. Reviewer, 2026-10-32']), "'Checked' of S2 must be");
  const folder = 'docs/investigations/shop';
  reports(problems({ [`${folder}/investigation.md`]: investigation(...READY, ['date: 2026-10-02', 'date: 2026-02-29']), [`${folder}/roadmap.md`]: '- S1. Done.\n' }), 'needs date');
  reports(problems({ [`${folder}/investigation.md`]: investigation(...READY, [/^- D1 \([^)]*\)/m, '- D1 (2026-02-30)']), [`${folder}/roadmap.md`]: '- S1. Done.\n' }), 'D1 has the date 2026-02-30');
  reports(spec([/^- \[\d{4}-\d{2}-\d{2}\]/m, '- [2026-02-30]']), "'Log' has an entry with the date 2026-02-30");
  for (const date of ['', ' YYYY-MM-DD', ' 2026-02-30']) {
    const dated = (status) => problems({ 'docs/adr/0001-a.md': edit(adr('0001', status), ['date: 2026-10-01', `date:${date}`]) });
    reports(dated('accepted'), '0001-a.md: an accepted ADR needs date (YYYY-MM-DD)');
    assert.deepEqual(dated('proposed'), []);
  }
});

test('every step of a ready roadmap has text', () => {
  const steps = (roadmap) => problems({ 'docs/investigations/shop/investigation.md': investigation(...READY), 'docs/investigations/shop/roadmap.md': roadmap });
  for (const step of ['- S1. ….', '- S1. …', '- S1.', '- S1.   ', '- S7. ...']) {
    assert.deepEqual(steps(`${step}\n\nText below.\n`), [`docs/investigations/shop/roadmap.md: '${step.trim()}' has no text, as in '- S1. <step>'`]);
    assert.equal(steps(`- S1. Done.\n${step}\n`).length, 1);
  }
  assert.equal(steps('- S1. Done.\n- S2. ….\n').length, 1);
  assert.deepEqual(steps('- S1. Зроблено.\n'), []);
});

test('past the draft every task names requirements that exist, and every requirement has a task', () => {
  reports(spec(['- [x] T3 (R1, R3)', '- [x] T3 (R1, R9)']), "T3 names 'R9', which is not a requirement under 'Requirements'");
  reports(spec(['- [x] T3 (R1, R3)', '- [x] T3 (R1)']), 'R3 has no task');
  reports(spec(['- [x] T3 (R1, R3)', '- [x] T3']), 'T3 names no requirement');
  assert.deepEqual(spec(['- [x] T3 (R1, R3)', '- [x] T3 (R1–R3)']), []);
  assert.deepEqual(spec(['- [x] T3 (R1, R3)', '- [x] T3 (R1-R2, R3)']), []);
  reports(spec(['- [x] T3 (R1, R3)', '- [x] T3 (R1–R9)']), "T3 names 'R9', which is not a requirement");
  reports(spec(['- [x] T3 (R1, R3)', '- [x] T3 (R3–R1)']), "T3 names 'R3–R1', which is not a requirement");
  reports(spec(['- [x] T3 (R1, R3)', '- [x] T3 (R1–R999999999)']), "T3 names 'R1–R999999999', which is not a requirement");
  reports(spec(['- R2.', '- R7.']), 'the requirements must be R1, R2, … in order');
  const noRequirements = edit(EXAMPLE, [/## Requirements\n[\s\S]*?\n## Constraints/, '## Constraints']);
  reports(problems({ [SPEC]: noRequirements }), 'an implemented spec needs requirements');
  const draft = edit(EXAMPLE, ['status: implemented', 'status: draft'], ['- [x] T3 (R1, R3)', '- [x] T3 (R9)']);
  assert.deepEqual(problems({ [SPEC]: draft }), []);
});

test('a spec past its draft and an accepted ADR keep none of the template', () => {
  reports(spec(['- R3. A successful', '- R3. <statement>. A successful']), "keeps the template's <statement>");
  reports(spec(['title: Limit', 'title: <short title> Limit']), "line 3 keeps the template's <short title>");
  assert.deepEqual(spec(['- R3. A successful', '- R3. `<statement>` in a code span. A successful']), []);
  assert.deepEqual(spec(['- R3. A successful', '- R3. ``a ` <statement>`` in a code span. A successful']), []);
  reports(spec(['- R3. A successful', '- R3. `a` <statement> `b`. A successful']), "keeps the template's <statement>");
  for (const [open, close] of [['```bash', '```'], ['~~~', '~~~'], ['````', '```\nnpm test -- <path>\n````']]) {
    const block = (after) => spec(['## Verification\n', `## Verification\n\n${open}\nnpm test -- <path>\n${close}\n${after}\n`]);
    assert.deepEqual(block(''), []);
    reports(block('Then <path>.'), "keeps the template's <path>");
  }
  assert.deepEqual(problems({ [SPEC]: edit(EXAMPLE, ['status: implemented', 'status: draft'], ['- R3. A successful', '- R3. <statement>. A successful']) }), []);
  reports(problems({ 'docs/adr/0001-a.md': adr('0001', 'accepted').replace('title: A decision', 'title: <short title>') }), "keeps the template's <short title>");
  assert.deepEqual(problems({ 'docs/adr/0001-a.md': adr('0001', 'proposed').replace('title: A decision', 'title: <short title>') }), []);
});

test('--ticket checks the spec of that ticket only', () => {
  const root = mkdtempSync(join(tmpdir(), 'kit-check-'));
  try {
    cpSync(join(KIT, 'docs'), join(root, 'docs'), { recursive: true });
    writeFileSync(join(root, SPEC), EXAMPLE);
    writeFileSync(join(root, 'docs/specs/ABC-9-other.md'), EXAMPLE.replace('ticket: ABC-123', 'ticket: ABC-9').replace('date: 2026-10-05', 'date: October'));
    writeFileSync(join(root, 'docs/adr/first.md'), adr('0001', 'accepted'));
    mkdirSync(join(root, 'docs/memory/sessions'), { recursive: true });
    writeFileSync(join(root, 'docs/memory/sessions/broken.md'), 'no front matter\n');
    assert.deepEqual(check(root, { ticket: 'ABC-123' }), []);
    reports(check(root, { ticket: 'ABC-9' }), 'ABC-9-other.md: an implemented spec needs approved_by and date');
    assert.equal(check(root, { ticket: 'ABC-9' }).length, 1);
    assert.deepEqual(check(root, { ticket: 'ABC-1' }), ["docs/specs: no spec ABC-1-<slug>.md with 'ticket: ABC-1'"]);
    // Files of other tickets are not read, so one without read access does not stop the check.
    if (process.platform !== 'win32' && process.getuid() !== 0) {
      chmodSync(join(root, 'docs/specs/ABC-9-other.md'), 0o000);
      assert.deepEqual(check(root, { ticket: 'ABC-123' }), []);
      chmodSync(join(root, 'docs/specs/ABC-9-other.md'), 0o644);
    }
    writeFileSync(join(root, 'docs/specs/ABC-123-A-other.md'), EXAMPLE.replace('ticket: ABC-123', 'ticket: ABC-123-A'));
    assert.deepEqual(check(root, { ticket: 'ABC-123' }), []);
    writeFileSync(join(root, 'docs/specs/ABC-1-broken.md'), 'no front matter\n');
    assert.deepEqual(check(root, { ticket: 'ABC-1' }), ["docs/specs/ABC-1-broken.md: no front matter between two '---' lines"]);
    reports(check(root), "docs/adr/first.md: the name must be '0001-<slug>.md'");
    reports(check(root), 'docs/memory/sessions/broken.md: no front matter');
    const cli = (...args) => spawnSync(process.execPath, [join(KIT, 'docs/specs/_tools/check.mjs'), ...args], { encoding: 'utf8' });
    assert.equal(cli(root, '--ticket', 'ABC-123').stdout, 'ok\n');
    assert.equal(cli('--ticket', 'ABC-1', root).status, 1);
    assert.match(cli(root, '--ticket').stdout, /--ticket needs the ticket key/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

const SESSIONS = 'docs/memory/sessions';
const RECORD = `---
date: 2026-12-27T14:30+02:00
title: Payment retries
agent: claude
branch: main
ticket:
commit: a1080d9
tags: payments, retry-policy
sources: src/pay.ts@3f2a91c, docs/adr/0004-retries.md@77b01de
supersedes:
---

# Payment retries

## Context

Why a declined payment is retried.

## Facts

- (verified) A payment is retried three times. Source: src/pay.ts:48.
- (user) The client does not want PayPal.
- (unverified) The bank counts every retry.

## Decisions

- Three retries, since the bank blocks the card after five. By: user.
`;
const NAME = '2026-12-27-1430-payment_retries.md';
const record = (...pairs) => problems({ [`${SESSIONS}/${NAME}`]: edit(RECORD, ...pairs) });

test('a memory record needs no ticket, spec or ADR', () => {
  assert.deepEqual(record(), []);
  assert.deepEqual(record(['branch: main', 'branch: none'], ['commit: a1080d9', 'commit: none'], [/^sources:.*$/m, 'sources:']), []);
  assert.deepEqual(record([/\n## Facts[\s\S]*$/, '']), []);
  assert.deepEqual(problems({ [`${SESSIONS}/${NAME}`]: RECORD.replace(/\n/g, '\r\n') }), []);
});

test('the front matter of a memory record is complete', () => {
  reports(record(['ticket:\n', '']), 'front matter keys');
  reports(record(['title: Payment retries', 'title:']), 'title is empty');
  reports(record(['branch: main', 'branch:']), 'branch is empty');
  reports(record(['commit: a1080d9', 'commit: HEAD']), 'commit must be a short sha or none');
  reports(record(['tags: payments, retry-policy', 'tags:']), 'tags needs at least one tag');
  reports(record(['retry-policy', 'Retry policy']), 'tag 2 must be in lower case');
  for (const source of ['src/pay.ts', 'src/pay.ts@main', '/src/pay.ts@3f2a91c', '../pay.ts@3f2a91c', 'src\\pay.ts@3f2a91c', 'C:/pay.ts@3f2a91c']) {
    assert.deepEqual(record(['src/pay.ts@3f2a91c', source]), [`${SESSIONS}/${NAME}: source 1 must be '<path from the root>@<hash>', as in src/pay.ts@3f2a91c`], source);
  }
});

test('a memory record has no section with nothing in it', () => {
  reports(record([/\n- Three[\s\S]*$/, '\n']), 'line 25 opens a section with nothing in it');
  assert.equal(record(['Why a declined payment is retried.', '']).length, 1);
});

test('the records of another project are not checked as those of this one', { skip: process.platform === 'win32' }, () => {
  const roots = ['a', 'b'].map(() => mkdtempSync(join(tmpdir(), 'kit-check-')));
  try {
    for (const root of roots) cpSync(join(KIT, 'docs'), join(root, 'docs'), { recursive: true });
    mkdirSync(join(roots[1], SESSIONS));
    writeFileSync(join(roots[1], SESSIONS, 'broken.md'), 'PRIVATE\n');
    symlinkSync(join(roots[1], SESSIONS), join(roots[0], SESSIONS));
    assert.deepEqual(check(roots[0]), [`${SESSIONS}: leads out of the project through a symbolic link, so its records are not read`]);
    // A link to a folder of the project is no way out.
    rmSync(join(roots[0], SESSIONS));
    mkdirSync(join(roots[0], 'records'));
    writeFileSync(join(roots[0], 'records', NAME), RECORD);
    symlinkSync(join(roots[0], 'records'), join(roots[0], SESSIONS));
    assert.deepEqual(check(roots[0]), []);
  } finally {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
  }
});

test('a memory record has no comments in its front matter, so a # is part of the value', () => {
  assert.deepEqual(record(['branch: main', 'branch: #123-run'], ['ticket:', 'ticket: #45'], ['title: Payment retries', 'title: Retries for #45 again']), []);
});

test('the title of a memory record is plain text for a YAML reader too', () => {
  for (const title of ['Invoice form: negative amounts', 'Invoice form:', '[draft] retries', '`next` and `done`', '"Retry" button', '@scope packages', '- retries', '#45 again']) {
    reports(record(['title: Payment retries', `title: ${title}`]), "title must have no ': '");
  }
  for (const title of ['Retries at 14:30, src/pay.ts:12', 'Form and sheet, negative amounts', "The bank's limit", '-1 as an amount', 'vel-remember `all`']) {
    assert.deepEqual(record(['title: Payment retries', `title: ${title}`]), []);
  }
});

test('a memory record is named after its date and time', () => {
  for (const date of ['2026-12-27', '2026-12-27T14:30', '2026-12-27T24:30+02:00', '2026-02-30T14:30+02:00', '']) {
    reports(record([/^date:.*$/m, `date: ${date}`]), 'date must be like 2026-12-27T14:30+02:00');
  }
  reports(record(['T14:30', 'T14:31']), "the file name must be '2026-12-27-1431-<slug>.md'");
  reports(problems({ [`${SESSIONS}/2026-12-27-1430-Payment retries.md`]: RECORD }), 'the slug in snake_case');
});

test('a memory record says where its facts and decisions come from', () => {
  reports(record(['- (user) The', '- The']), "line 22 under 'Facts' needs a mark");
  reports(record(['(unverified)', '(guess)']), 'needs a mark');
  reports(record([' Source: src/pay.ts:48.', '']), "line 21 under 'Facts' is verified and needs its 'Source:");
  reports(record([' By: user.', '']), "line 27 under 'Decisions' needs 'By:");
  // A list written otherwise, or a second section of the same name, is no way around it.
  reports(record(['- (verified) A', '* (verified) A']), "line 21 under 'Facts' must start with '- '");
  reports(record(['- Three', '1. Three']), "line 27 under 'Decisions' must start with '- '");
  reports(record([/$/, '\n## Facts\n\n- (user) More.\n']), 'line 29 gives the section of line 19 a second time');
  assert.deepEqual(record(['PayPal.', 'PayPal.\n  Nor Stripe.\n\n  - Because of the fees.']), []);
  reports(record(['Why a declined payment is retried.', '']), "'Context' has no text");
  reports(problems({ [`${SESSIONS}/${NAME}`]: fixture('docs/memory/_template/session.md') }), "keeps the template's <short title>");
});

test('a memory record supersedes older records only', () => {
  const older = '2026-11-12-1015-payment_retries.md';
  const old = edit(RECORD, ['2026-12-27T14:30', '2026-11-12T10:15']);
  const pair = (first, second) => problems({ [`${SESSIONS}/${older}`]: first, [`${SESSIONS}/${NAME}`]: second });
  assert.deepEqual(pair(old, edit(RECORD, ['supersedes:', `supersedes: ${older}`])), []);
  reports(record(['supersedes:', `supersedes: ${older}`]), 'record 1 under supersedes is not in docs/memory/sessions');
  reports(record(['supersedes:', `supersedes: ${NAME}`]), 'record 1 under supersedes is not older');
  reports(pair(edit(old, ['supersedes:', `supersedes: ${NAME}`]), RECORD), `${older}: record 1 under supersedes is not older`);
  // A record that cannot be read is reported once, and not as missing.
  assert.deepEqual(pair('broken\n', edit(RECORD, ['supersedes:', `supersedes: ${older}`])), [`${SESSIONS}/${older}: no front matter between two '---' lines`]);
});
