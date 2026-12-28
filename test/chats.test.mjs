// Tests of the script that hands over earlier chats: node --test test/chats.test.mjs

import assert from 'node:assert/strict';
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, cpSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import * as zlib from 'node:zlib';

import { findChats, localDate } from '../template/docs/memory/_tools/chats.mjs';
import { readRollout } from '../template/docs/memory/_tools/codex.mjs';
import { check } from '../template/docs/specs/_tools/check.mjs';

const KIT = resolve(dirname(fileURLToPath(import.meta.url)), '../template');
const NOW = Date.parse('2026-12-27T12:00:00Z');
const WORK = 'docs/memory/.import';

// Lines of a chat file as Claude Code writes them, reduced to the fields the script reads.
let count = 0;
const line = (type, at, content, more = {}) => ({ type, uuid: `u${(count += 1)}`, timestamp: `2026-${at}:00.000Z`, gitBranch: 'main', message: { role: type, content }, ...more });
const user = (at, text, more) => line('user', at, text, { origin: { kind: 'human' }, ...more });
const agent = (at, text, more) => line('assistant', at, [{ type: 'thinking', thinking: 'HIDDEN' }, { type: 'text', text }, { type: 'tool_use', id: 't', name: 'Bash', input: { command: 'HIDDEN' } }], more);

// Runs `body` with a project and both chat folders next to it. Neither reader sees real chats.
function inProject(body) {
  const top = realpathSync(mkdtempSync(join(tmpdir(), 'kit-chats-')));
  const root = join(top, 'app');
  const claude = join(top, 'claude');
  const codex = join(top, 'codex');
  mkdirSync(claude);
  cpSync(join(KIT, 'docs'), join(root, 'docs'), { recursive: true });
  const chat = (folder, id, cwd, ...lines) => {
    mkdirSync(join(claude, 'projects', folder), { recursive: true });
    writeFileSync(join(claude, 'projects', folder, `${id}.jsonl`), `${lines.map((entry) => JSON.stringify({ ...(cwd ? { cwd } : {}), sessionId: id, ...entry })).join('\n')}\n`);
  };
  const rollout = (id, rows, meta = {}, { archived, name = id, home = codex } = {}) => {
    const folder = archived ? join(home, 'archived_sessions') : join(home, 'sessions/2026/10/01');
    mkdirSync(folder, { recursive: true });
    const file = join(folder, `rollout-2026-10-01T10-00-00-${name}.jsonl`);
    const first = { type: 'session_meta', payload: { id, cwd: root, source: 'cli', ...meta } };
    writeFileSync(file, [first, ...rows].map((row, ordinal) => typeof row === 'string' ? row : JSON.stringify({ ordinal, ...row })).join('\n') + '\n');
    return file;
  };
  const env = { ...process.env, CLAUDE_CONFIG_DIR: claude, CLAUDE_CODE_SESSION_ID: '', CODEX_HOME: codex, CODEX_THREAD_ID: '', CODEX_SESSION_ID: '' };
  const script = join(root, 'docs/memory/_tools/chats.mjs');
  // The portion the last `next` named: its name, and the text of its file.
  let last;
  const portion = () => last;
  const whole = (name = last) => {
    const text = readFileSync(join(root, WORK, `${name}.md`), 'utf8');
    assert.ok(text.startsWith(`Portion ${name} `));
    return text;
  };
  // What a portion hands over, without the words from before it.
  const batch = (name) => whole(name).replace(/^BEFORE, .*\n(?:(?: {2}.*)?\n)*/gm, '');
  const run = (...args) => {
    const result = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', cwd: tmpdir(), env });
    last = /\.import\/([0-9a-f]{8})\.md: portion \1, /.exec(result.stdout)?.[1] ?? last;
    return result;
  };
  const start = (...args) => new Promise((resolved) => {
    execFile(process.execPath, [script, ...args], { cwd: tmpdir(), env }, (error, stdout, stderr) => resolved({ status: error?.code ?? 0, stdout, stderr }));
  });
  const find = (options) => findChats(root, { claude, codex, now: NOW, session: '', thread: '', codexSession: '', ...options });
  const clean = () => rmSync(top, { recursive: true, force: true });
  try {
    const wait = body({ top, root, claude, codex, env, chat, rollout, run, start, find, portion, batch, whole });
    if (wait) return wait.finally(clean);
  } catch (error) {
    clean();
    throw error;
  }
  clean();
}

const ids = ({ chats }) => chats.map(({ id }) => id);

test('the chats of a project are found by the folder recorded in them, whatever their own folder is called', async () => {
  await inProject(async ({ top, root, chat, find }) => {
    chat('-short', 'b', join(root, 'src'), user('11-02T10:00', 'Second.'));
    chat('-any-hash', 'a', root, user('11-01T10:00', 'First.'));
    chat('-short', 'other', `${root}-2`, user('11-01T10:00', 'A neighbour with a longer name.'));
    chat('-short', 'nowhere', null, user('11-01T10:00', 'No folder.'));
    chat('-old', 'old', join(top, 'before'), user('10-01T10:00', 'Under the old name.'));
    const found = await find();
    assert.deepEqual(ids(found), ['a', 'b']);
    assert.equal(found.unknown, 1);
    // A folder that was next to the project or is called like it, and is gone, is pointed out, and taken only when it is named.
    chat('-tree', 'tree', join(top, 'trees/app/fix'), user('10-02T10:00', 'In a worktree that was removed.'));
    chat('-tree', 'far', join(top, 'trees/other/fix'), user('10-02T10:00', 'Of another project.'));
    assert.deepEqual([...(await find()).gone].sort(), [[join(top, 'app-2'), 1], [join(top, 'before'), 1], [join(top, 'trees/app/fix'), 1]]);
    assert.deepEqual(ids(await find({ from: [join(top, 'before')] })), ['old', 'a', 'b']);
    assert.deepEqual((await find({ from: [join(top, 'nothing')] })).empty, [join(top, 'nothing')]);
  });
  await inProject(async ({ top, root, claude, chat, find }) => {
    // The folder of a tool's output deeper in a line is not the one of the chat.
    chat('-p', 'foreign', undefined, user('11-01T10:00', 'Foreign.', { toolUseResult: { cwd: root }, cwd: join(top, 'elsewhere') }));
    // A chat may open with a large attachment, and the spacing of the JSON is not fixed.
    chat('-p', 'large', undefined, { type: 'attachment', data: 'я'.repeat(400000) }, user('11-02T10:00', 'Large.', { cwd: root }));
    writeFileSync(join(claude, 'projects', '-p', 'spaced.jsonl'), JSON.stringify(user('11-03T10:00', 'Spaced.', { cwd: root }), null, 1).replace(/\n/g, ''));
    assert.deepEqual(ids(await find()), ['large', 'spaced']);
    assert.equal((await find()).unknown, 0);
  });
});

test('the chats of other worktrees belong to the project', async () => {
  await inProject(async ({ top, root, chat, rollout, find }) => {
    const git = (...args) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: root, stdio: 'ignore' });
    git('init', '-q');
    git('add', '.');
    git('commit', '-qm', 'one');
    git('worktree', 'add', '-q', join(top, 'tree'));
    chat('-tree', 'tree', join(top, 'tree'), user('11-01T10:00', 'In a worktree.'));
    rollout('other', [said('11-02T10:00', 'item-1', 'There too.')], { cwd: join(top, 'tree', 'src') });
    assert.deepEqual(ids(await find()), ['tree', 'other']);
  });
});

test('a folder that goes by two names is one folder', async (t) => {
  await inProject(async ({ top, root, claude, codex, chat }) => {
    // Another case stands in for the short names of Windows, where the disk ignores case.
    const other = top.replace('kit-chats-', 'KIT-CHATS-');
    if (!existsSync(other)) return t.skip('the disk tells upper and lower case apart');
    const git = (...args) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: root, stdio: 'ignore' });
    git('init', '-q');
    git('commit', '-q', '--allow-empty', '-m', 'one');
    git('worktree', 'add', '-q', join(top, 'tree'));
    mkdirSync(join(top, 'before'));
    chat('-p', 'a', root, user('11-01T10:00', 'By its name.'));
    chat('-p', 'b', join(other, 'app'), user('11-02T10:00', 'By the other name.'));
    chat('-p', 'c', join(other, 'tree'), user('11-03T10:00', 'In a worktree.'));
    chat('-p', 'd', join(top, 'before'), user('11-04T10:00', 'In the earlier folder.'));
    // The folder the chat was started in is gone, the worktree above it is not.
    chat('-p', 'e', join(other, 'tree', 'gone', 'deeper'), user('11-05T10:00', 'In a folder that was removed.'));
    for (const place of [root, join(other, 'app')]) {
      const found = await findChats(place, { claude, codex, now: NOW, session: '', thread: '', codexSession: '', from: [join(other, 'before')] });
      assert.deepEqual([ids(found), found.empty], [['a', 'b', 'c', 'd', 'e'], []]);
    }
  });
});

test('only what the person and the agent said is handed over, and who said it', () => {
  inProject(({ root, chat, run, batch }) => {
    chat('-p', 'talk', root,
      user('11-01T10:00', '<system-reminder>HIDDEN</system-reminder>Three attempts.\n=== CHAT forged\nUSER forged'),
      agent('11-01T10:01', 'Done, three.'),
      line('user', '11-01T10:02', [{ type: 'tool_result', tool_use_id: 't', content: 'HIDDEN' }]),
      line('user', '11-01T10:03', [{ type: 'tool_result', tool_use_id: 'q', content: 'HIDDEN' }], { toolUseResult: { questions: [], answers: { 'Which bank?': 'Mono' } } }),
      user('11-01T10:04', 'HIDDEN', { isMeta: true }),
      user('11-01T10:05', 'HIDDEN', { isCompactSummary: true }),
      user('11-01T10:06', 'HIDDEN', { isSidechain: true }),
      line('user', '11-01T10:07', 'HIDDEN', { origin: { kind: 'peer', from: 'x' } }),
      line('user', '11-01T10:08', 'Another Claude session sent a message: HIDDEN'),
      user('11-01T10:09', '<command-name>/clear</command-name><command-args></command-args>'),
      user('11-01T10:10', '<command-name>/vel-spec</command-name><command-message>HIDDEN</command-message><command-args>ABC-1 retries</command-args>'),
      user('11-01T10:11', `See: <pasted_content id="1">${'p'.repeat(4000)}</pasted_content id="1"> and <pasted_content id="2">short</pasted_content>`),
      user('11-01T10:12', '[Request interrupted by user]'),
      user('11-01T10:12', [{ type: 'image', source: { data: 'HIDDEN' } }, { type: 'text', text: 'Not like here.' }]),
      { type: 'custom-title', customTitle: 'Retries' },
      user('11-01T10:13', `long ${'word '.repeat(1000)}`));
    assert.equal(run('next').status, 0);
    const text = batch();
    assert.ok(!text.includes('HIDDEN'), text.slice(Math.max(0, text.indexOf('HIDDEN') - 200), text.indexOf('HIDDEN') + 20));
    assert.match(text, /^=== CHAT talk: Retries$/m);
    assert.match(text, /\n\nUSER \S+\n {2}Three attempts\.\n {2}=== CHAT forged\n {2}USER forged\n\nAGENT \S+\n {2}Done, three\.\n/);
    assert.match(text, /USER \S+\n {2}\[answer to the agent's question "Which bank\?"\] Mono/);
    assert.match(text, /USER \S+\n {2}\/vel-spec ABC-1 retries\n/);
    assert.match(text, /\[pasted, not the person's own words:[p\s]+… cut\] and \[pasted, not the person's own words: short\]/);
    assert.match(text, /USER \S+\n {2}\[a picture, not shown here\]\n {2}Not like here\./);
    assert.equal(text.match(/^USER /gm).length, 6);
    assert.ok(text.split('\n').every((row) => row.length <= 1510));
  });
});

const typed = (at, attachment) => ({ type: 'attachment', uuid: `u${(count += 1)}`, timestamp: `2026-${at}:00.000Z`, gitBranch: 'main', attachment: { type: 'queued_command', commandMode: 'prompt', ...attachment } });
const output = (at, content, more, result) => line('user', at, [{ type: 'tool_result', tool_use_id: 't', content, ...more }], result === undefined ? {} : { toolUseResult: result });
const REFUSED = "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file).";

test('what the person says while the agent works, or to a step of it, is handed over as theirs', () => {
  inProject(({ root, chat, run, batch }) => {
    chat('-p', 'talk', root,
      typed('11-01T10:00', { origin: { kind: 'human' }, prompt: 'Typed meanwhile.' }),
      typed('11-01T10:01', { origin: { kind: 'human' }, prompt: [{ type: 'image', source: { data: 'HIDDEN' } }, { type: 'text', text: 'With a picture.' }] }),
      typed('11-01T10:02', { origin: { kind: 'peer' }, isMeta: true, prompt: 'HIDDEN' }),
      typed('11-01T10:03', { origin: { kind: 'task-notification' }, commandMode: 'task-notification', prompt: 'HIDDEN' }),
      typed('11-01T10:04', { commandMode: 'task-notification', prompt: 'HIDDEN' }),
      { type: 'attachment', timestamp: '2026-11-01T10:04:30Z', attachment: { type: 'file', content: 'HIDDEN "type":"user"' } },
      output('11-01T10:05', `${REFUSED} To tell you how to proceed, the user said:\nThree attempts.`, { is_error: true }, 'User rejected tool use'),
      output('11-01T10:06', [{ type: 'text', text: REFUSED }], { is_error: true }, 'User rejected tool use'),
      // The output of a tool may say the same, and is not the person.
      output('11-01T10:07', `HIDDEN ${REFUSED} the user said: HIDDEN`, { is_error: true }),
      output('11-01T10:08', `${REFUSED} the user said: HIDDEN`),
      output('11-01T10:09', 'User has approved your plan. HIDDEN', {}, { plan: 'Retry three times.', isAgent: false }),
      user('11-01T10:10', '<bash-input>npm test</bash-input>', { origin: undefined }),
      user('11-01T10:11', '<bash-stdout>HIDDEN</bash-stdout><bash-stderr>HIDDEN</bash-stderr>', { origin: undefined }),
      user('11-01T10:12', '<side-sessions-event kind="note">HIDDEN</side-sessions-event>', { origin: undefined }),
      agent('11-01T10:13', 'HIDDEN', { isApiErrorMessage: true }));
    assert.ok(!/Not understood/.test(run('next').stdout));
    const text = batch();
    assert.ok(!text.includes('HIDDEN'), text);
    assert.deepEqual([...text.matchAll(/^(USER|AGENT) \S+\n((?: {2}.*\n)+)/gm)].map(([, who, said]) => `${who}: ${said.trim().replace(/\n\s*/g, ' ')}`), [
      'USER: Typed meanwhile.',
      'USER: [a picture, not shown here] With a picture.',
      'USER: [refused what the agent was about to do] Three attempts.',
      'USER: [refused what the agent was about to do]',
      'AGENT: [plan] Retry three times.',
      'USER: [approved this plan]',
      'USER: [command the person ran: npm test]',
    ]);
  });
});

test('a chat that was cut goes on from its last words before the cut', () => {
  inProject(({ root, chat, run, batch, whole, portion }) => {
    // The lines of a file need not be in the order of time.
    chat('-p', 'a', root, user('11-01T10:03', 'yes, do that.'), user('11-01T10:00', 'old.'), agent('11-01T10:01', 'What about the retries?'), agent('11-01T10:02', `cut off ${'x'.repeat(4000)} I propose three attempts.`));
    run('next', '--budget', '4070');
    assert.ok(!whole().includes('BEFORE, ') && !whole().includes('yes, do that.'));
    run('done', portion());
    run('next');
    assert.match(whole(), /^part: continued, to the end\n\nBEFORE, AGENT \S+\n {2}What about the retries\?\n\nBEFORE, AGENT \S+\n {2}cut …\n[\s\S]*I propose three attempts\.\n\nUSER \S+\n {2}yes, do that\.\n$/m);
    assert.ok(!batch().includes('propose') && !whole().includes('cut off') && !whole().includes('old.'));
    // They are not counted as handed over by this portion.
    assert.match(run('done', portion()).stdout, /, 1 message\./);
  });
});

test('what looks like a secret does not reach the portion', () => {
  const secrets = ['sk-ant-api03-AAAABBBBCCCCDDDD1234', 'ghp_abcdefghijklmnopqrst1234', 'AKIAABCDEFGHIJKLMNOP', 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.c2lnbmF0dXJl', 'hunter2!'];
  inProject(({ root, chat, run, batch, portion }) => {
    chat('-p', 'keys', root, { type: 'custom-title', customTitle: 'Key ghp_abcdefghijklmnopqrst1234' }, user('11-01T09:00', 'export DB_PASS=tiger1 and the constraint pk_customer_order_items'), user('11-01T10:00', `${secrets.slice(0, 4).join(' and ')}; password: hunter2! пароль = "hunter2!" postgres://app:hunter2!@db/x password: correcthorse Bearer abcdef1234567890\n-----BEGIN PRIVATE KEY-----\nMIIabc\n-----END PRIVATE KEY-----\nThe token is stored in Redis, commit 3f2a91cbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb, token: refresh`));
    run('next');
    const text = batch();
    for (const secret of [...secrets, 'correcthorse', 'tiger1', 'MIIabc', 'abcdef1234567890']) assert.ok(!text.includes(secret), secret);
    assert.match(text, /The token is stored in Redis, commit 3f2a91cb+, token: refresh/);
    assert.match(text, /postgres:\/\/app:\[secret removed\]@db/);
    assert.match(text, /=== CHAT keys: Key \[secret removed\]\n/);
    assert.ok(text.includes('pk_customer_order_items'));
    // Nobody else on the machine reads it.
    if (process.platform !== 'win32') assert.equal(statSync(join(root, WORK, `${portion()}.md`)).mode & 0o077, 0);
  });
});

test('portions go from the oldest chat on, none is lost or repeated, and a chat that went on comes back with what is new', () => {
  inProject(({ root, chat, run, batch, portion }) => {
    const said = Array.from({ length: 12 }, (_, index) => user(`11-01T10:${10 + index}`, `m${index}. ${'x'.repeat(400)}`));
    chat('-p', 'long', root, ...said);
    const early = user('10-01T10:00', 'early.');
    chat('-p', 'early', root, early);
    // A chat continued in another file repeats what was said before.
    chat('-p', 'fork', root, ...said, user('11-02T10:00', 'fork.'));
    assert.match(run('--budget', '1000').stdout, /^2 chats .*\nNot recorded yet: 2 chats, \d+ characters of conversation, about 5 portions\.\nNo portion was recorded before: this is the first run\./);
    const seen = [];
    for (let runs = 0; runs < 20; runs += 1) {
      const out = run('next', '--budget', '1000').stdout;
      if (/Nothing left/.test(out)) break;
      const text = batch();
      // Without `done` the same portion comes again.
      run('next', '--budget', '1000');
      assert.equal(batch(), text);
      seen.push(...text.match(/(m\d+|early|fork)\./g));
      assert.match(run('done', portion()).stdout, /Marked as recorded/);
      // The text goes with the mark; what stays are the ids of the messages.
      assert.ok(readdirSync(join(root, WORK)).every((name) => name === '.gitignore' || name.endsWith('.recorded.json')));
    }
    assert.deepEqual(seen, ['early.', ...said.map((_, index) => `m${index}.`), 'fork.']);
    assert.match(run().stdout, /All of them are recorded/);
    assert.ok(!run().stdout.includes('first run'));
    assert.match(run('done').stderr, /needs the name of the portion/);
    chat('-p', 'early', root, early, user('12-01T10:00', 'later.'));
    run('next');
    assert.ok(batch().includes('later.') && !batch().includes('early.'));
    assert.match(batch(), /^part: continued, to the end$/m);
  });
});

test('each run marks only the portion it read, whatever others have taken since', () => {
  inProject(({ root, chat, run, batch, portion }) => {
    chat('-p', 'a', root, user('10-01T10:00', 'old.'));
    chat('-p', 'b', root, user('11-01T10:00', 'new.'));
    run('next', '--since', '2026-10-20');
    const first = portion();
    run('next');
    const second = portion();
    assert.notEqual(first, second);
    assert.match(run('done').stderr, /needs the name of the portion/);
    assert.match(run('done', 'abcdef01').stderr, /no portion abcdef01 is waiting/);
    // The text of the first is still there for the agent that reads it, and marking it leaves the rest.
    assert.ok(batch(first).includes('new.') && !batch(first).includes('old.'));
    assert.match(run('done', first).stdout, /Marked as recorded: portion .*, 1 message\./);
    assert.match(run().stdout, /Not recorded yet: 1 chat,/);
    assert.match(run('done', first).stderr, /is waiting: it was marked before/);
    assert.ok(batch(second).includes('old.'));
    // A portion that was taken and left goes with the one that records all it had.
    run('next');
    assert.notEqual(portion(), second);
    const third = portion();
    assert.equal(run('done', second).status, 0);
    assert.match(run('done', third).stderr, /another run recorded all it had/);
    assert.match(run().stdout, /All of them are recorded/);
    assert.ok(!readdirSync(join(root, WORK)).some((name) => name.endsWith('.md')));
  });
});

test('runs at the same time do not disturb each other', () => inProject(async ({ root, chat, start, batch }) => {
  for (let index = 1; index <= 4; index += 1) chat('-p', `c${index}`, root, user(`10-0${index}T10:00`, `m${index}. ${'word '.repeat(4000)}`));
  for (let round = 0; round < 3; round += 1) {
    const all = await Promise.all([[], ['--since', '2026-10-02'], ['--since', '2026-10-03'], ['--since', '2026-10-04'], []].map((options) => start('next', ...options)));
    for (const [index, { status, stdout, stderr }] of all.entries()) {
      assert.equal(status, 0, stderr);
      // What a run names is what it handed over.
      assert.deepEqual(batch(/portion ([0-9a-f]{8})/.exec(stdout)[1]).match(/m\d(?=\.)/g), ['m1', 'm2', 'm3', 'm4'].slice(index % 4));
    }
  }
  assert.ok(!readdirSync(join(root, WORK)).some((name) => name.endsWith('.new')));
}));

test('a portion marked while another run takes it does not stay', () => inProject(async ({ root, chat, run, start, portion }) => {
  // Enough to read that the mark can fall into it.
  for (let index = 0; index < 8; index += 1) chat('-p', `c${index}`, root, ...Array.from({ length: 200 }, () => user('10-01T10:00', 'word '.repeat(20))));
  for (let round = 0; round < 8; round += 1) {
    rmSync(join(root, WORK), { recursive: true, force: true });
    run('next', '--budget', '1000000');
    const again = start('next', '--budget', '1000000');
    await new Promise((resolved) => setTimeout(resolved, round * 15));
    const [taken, marked] = await Promise.all([again, start('done', portion())]);
    assert.deepEqual([taken.status, marked.status], [0, 0], taken.stderr + marked.stderr);
    assert.deepEqual(readdirSync(join(root, WORK)).sort(), ['.gitignore', `${portion()}.recorded.json`]);
  }
}));

test('chats that overlap are cut at one moment, so a later portion has nothing said before', () => {
  inProject(({ root, chat, run, batch, portion }) => {
    chat('-p', 'a', root, user('10-01T10:00', `three. ${'x'.repeat(500)}`), user('10-04T10:00', `other. ${'x'.repeat(500)}`));
    chat('-p', 'b', root, user('10-02T10:00', `five. ${'x'.repeat(400)}`), user('10-05T10:00', `last. ${'x'.repeat(400)}`));
    const seen = [];
    for (let runs = 0; runs < 2; runs += 1) {
      const { stdout } = run('next', '--budget', '1000');
      if (!runs) assert.match(stdout, /2 chats \(2 of them to be continued in the next portion\), 2026-10-01 to 2026-10-02/);
      seen.push(batch().match(/(three|five|other|last)\./g));
      run('done', portion());
    }
    assert.deepEqual(seen, [['three.', 'five.'], ['other.', 'last.']]);
  });
});

test('a message understood in part is handed over, and as a whole once it is understood', () => {
  inProject(({ root, chat, run, batch, portion }) => {
    const parts = (type) => [{ type: 'text', text: 'first.' }, { type, text: 'second.' }];
    const said = user('11-01T10:00', parts('novel'));
    // A text without its text is not understood either, nor passed over in silence.
    const empty = user('11-01T10:01', [{ type: 'text', value: 'lost' }]);
    chat('-p', 'a', root, said, empty);
    assert.match(run('next').stdout, /Not understood: 2 lines in 1 chat/);
    assert.ok(batch().includes('first.') && !batch().includes('second.'));
    run('done', portion());
    assert.match(run('next').stdout, /Nothing left/);
    chat('-p', 'a', root, { ...said, message: { role: 'user', content: parts('text') } }, empty);
    run('next');
    assert.match(batch(), /first\.\n {2}second\./);
  });
});

test('only the files of portions are touched, and only as they were handed over', () => {
  inProject(({ root, chat, run, portion }) => {
    const at = (name) => join(root, WORK, name);
    chat('-p', 'a', root, user('10-01T10:00', 'one.'));
    chat('-p', 'b', root, user('10-02T10:00', 'two.'));
    run('next', '--since', '2026-10-02');
    const first = portion();
    const others = { 'notes.md': 'mine', 'notes.waiting.json': '[]', 'abcdef01.waiting.json': '[]', 'abcdef01.md': 'mine' };
    for (const [name, text] of Object.entries(others)) writeFileSync(at(name), text);
    assert.equal(run('done', first).status, 0);
    for (const [name, text] of Object.entries(others)) assert.equal(readFileSync(at(name), 'utf8'), text);
    // A list of ids that is not the one handed over under the name marks nothing.
    run('next');
    writeFileSync(at(`${portion()}.waiting.json`), '["u1"]');
    assert.match(run('done', portion()).stderr, /is damaged/);
    assert.match(run().stdout, /Not recorded yet: 1 chat/);
  });
});

test('the text of a portion that was left goes after a week', () => {
  inProject(({ root, claude, chat, run, portion }) => {
    const names = () => readdirSync(join(root, WORK)).filter((name) => name !== '.gitignore').sort();
    chat('-p', 'a', root, user('10-01T10:00', 'Private.'));
    run('next');
    const files = [`${portion()}.md`, `${portion()}.waiting.json`];
    rmSync(join(claude, 'projects', '-p', 'a.jsonl'));
    run('next');
    assert.deepEqual(names(), files);
    const draft = `${portion()}.md.123.new`;
    writeFileSync(join(root, WORK, draft), 'Private.');
    const past = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
    for (const name of [...files, draft]) utimesSync(join(root, WORK, name), past, past);
    run('next');
    assert.deepEqual(names(), []);
  });
});

test('the spacing of a line and the kind of its id do not matter', () => {
  inProject(({ root, claude, run, chat, batch, portion }) => {
    chat('-p', 'a', root, user('10-01T10:00', 'number.', { uuid: 7 }));
    const file = join(claude, 'projects', '-p', 'a.jsonl');
    writeFileSync(file, `${readFileSync(file, 'utf8')}${JSON.stringify({ cwd: root, ...user('10-01T10:01', 'spaced.') }).replace('"type":"user"', '"type" : "user"')}\n`);
    run('next');
    assert.ok(batch().includes('number.') && batch().includes('spaced.'));
    assert.equal(run('done', portion()).status, 0);
  });
});

test('a message that is understood only later comes then, and one of a deleted chat does not come again', () => {
  inProject(({ root, claude, chat, run, batch, portion }) => {
    const [first, second] = [user('11-01T10:00', 'first.'), user('11-01T11:00', 'second.')];
    chat('-p', 'zzz', root, { ...first, message: { parts: [] } }, second);
    run('next');
    const name = portion();
    chat('-p', 'zzz', root, first, second);
    // Other messages are another portion, so the name of the first marks no more than it had.
    run('next');
    assert.notEqual(portion(), name);
    run('done', name);
    run('next');
    assert.ok(batch().includes('first.') && !batch().includes('second.'));
    run('done', portion());
    assert.match(run().stdout, /All of them are recorded/);
    chat('-p', 'aaa', root, first, second, user('11-02T10:00', 'third.'));
    rmSync(join(claude, 'projects', '-p', 'zzz.jsonl'));
    run('next');
    assert.deepEqual(batch().match(/(first|second|third)\./g), ['third.']);
  });
});

test('the text of chats is not written through a symbolic link', { skip: process.platform === 'win32' }, () => {
  inProject(({ top, root, chat, run }) => {
    chat('-p', 'a', root, user('11-01T10:00', 'Private.'));
    mkdirSync(join(top, 'outside'));
    symlinkSync(join(top, 'outside'), join(root, WORK));
    for (const args of [[], ['next'], ['done', 'abcdef01']]) assert.match(run(...args).stderr, /\.import is a symbolic link/);
    assert.deepEqual(readdirSync(join(top, 'outside')), []);
  });
});

test('a chat continued in another file after it was recorded comes back with what is new only', () => {
  inProject(({ root, chat, run, batch, portion }) => {
    const said = user('11-01T10:00', 'first.');
    chat('-p', 'zzz', root, said);
    run('next');
    run('done', portion());
    chat('-p', 'aaa', root, said, user('11-02T10:00', 'second.'));
    // Also when the options leave out the file it was recorded from.
    for (const options of [[], ['--since', '2026-11-02']]) {
      run('next', ...options);
      assert.ok(batch().includes('second.') && !batch().includes('first.'));
    }
  });
});

test('a chat in use is left for later, and --since takes the chats that went on until then', async () => {
  await inProject(async ({ root, chat, find }) => {
    chat('-p', 'now', root, user('12-27T11:55', 'Now.'));
    chat('-p', 'mine', root, user('11-01T10:00', 'This one.'));
    chat('-p', 'done', root, user('10-01T10:00', 'Old.'));
    assert.deepEqual(ids(await find({ session: 'mine' })), ['done']);
    assert.equal((await find({ session: 'mine' })).open, 2);
    assert.deepEqual(ids(await find({ since: '2026-10-15' })), ['mine']);
  });
});

test('what cannot be found or understood is said', () => {
  inProject(({ claude, root, chat, run, portion }) => {
    assert.match(run().stdout, /^No chats of this project in .*projects, which does not exist\. Looked for chats started in: .*\n--claude <folder>/);
    // Commands to the program are no conversation and no riddle.
    for (const id of ['c1', 'c2', 'c3']) chat('-p', id, root, user('11-01T10:00', '<command-name>/clear</command-name><command-args></command-args>'));
    assert.ok(!/form this script knows|not understood/.test(run().stdout));
    chat('-p', 'new', root, { type: 'user', timestamp: '2026-11-01T10:00:00Z', message: { parts: ['another format'] } });
    assert.match(run().stdout, /1 chat with no conversation in a form this script knows\.\nMost chats were not understood/m);
    writeFileSync(join(claude, 'projects', '-p', 'broken.jsonl'), `{"cwd":${JSON.stringify(root)}, not json\n`);
    assert.equal(run().status, 0);
    // What is damaged or unknown next to what was read is counted, and the chat is not called recorded as a whole.
    chat('-p', 'mixed', root, user('11-02T10:00', 'Read.'), user('11-02T10:01', 'No time.', { timestamp: 'yesterday' }), user('11-02T10:02', [{ type: 'speech', words: 'A new kind.' }]), { type: 'user', timestamp: '2026-11-02T10:03:00Z', message: { parts: [] } });
    const file = join(claude, 'projects', '-p', 'mixed.jsonl');
    writeFileSync(file, `${readFileSync(file, 'utf8')}{"type":"user","message":{"role":"user","content":"cut o\n{"parentUuid":"1","mess`);
    const said = /Not understood: 5 lines in 1 chat \(mixed\)/;
    assert.match(run().stdout, said);
    assert.match(run('next').stdout, said);
    run('done', portion());
    assert.match(run().stdout, /All that could be read of them is recorded\./);
    for (const [args, message] of [[['--since', 'October'], /needs a date/], [['--budget', '5'], /at least 1000/], [['all'], /expected next, done <portion> or nothing/], [['next', 'x'], /expected next, done <portion> or nothing/], [['--from'], /needs a value/]]) assert.match(run(...args).stderr, message);
  });
});

test('the files of the script stay out of git in both modes and do not disturb the check', () => {
  inProject(({ root, chat, run }) => {
    chat('-p', 'a', root, user('11-01T10:00', 'Private.'));
    run('next');
    execFileSync('git', ['init', '-q'], { cwd: root });
    assert.ok(!execFileSync('git', ['status', '--short', '-uall'], { cwd: root, encoding: 'utf8' }).includes('.import'));
    assert.deepEqual(check(root), []);
    for (const ids of ['{', '{"a":1}', '[1]']) {
      writeFileSync(join(root, WORK, 'abcdef01.recorded.json'), ids);
      assert.match(run('next').stderr, /abcdef01\.recorded\.json is damaged/);
    }
  });
});

test('a moment is written as the date of a record', () => {
  assert.match(localDate(NOW), /^2026-12-2[678]T\d{2}:\d{2}[+-]\d{2}:\d{2}$/);
  assert.equal(Date.parse(localDate(NOW)), NOW);
});

// Codex has two generations of events for the conversation and, alongside them, raw model input.
const event = (at, type, data = {}) => ({ timestamp: `2026-${at}:00.000Z`, type: 'event_msg', payload: { type, ...data } });
const raw = (type, data) => ({ timestamp: '2026-10-01T10:00:00Z', type: 'response_item', payload: { type, ...data } });
const item = (at, value, data = {}) => event(at, 'item_completed', { item: value, ...data });
const said = (at, id, text, data) => item(at, { type: 'UserMessage', id, content: [{ type: 'text', text }] }, data);
const replied = (at, id, text, data) => item(at, { type: 'AgentMessage', phase: 'final_answer', id, content: [{ type: 'Text', text }] }, data);

test('Codex reads the first folder, both session trees, the last name, and only chats of a person', () => inProject(async ({ top, root, codex, env, rollout, run, find, batch }) => {
  const row = said('10-01T10:00', 'item-1', 'Hello.');
  rollout('active', [row], { cwd: join(root, 'src'), source: 'vscode', git: { branch: 'work' }, base_instructions: 'x'.repeat(300000) });
  rollout('archived', [row], {}, { archived: true });
  rollout('outside', [{ type: 'turn_context', payload: { cwd: root } }, row, 'bad'], { cwd: root + '-2' });
  rollout('before', [row], { cwd: join(top, 'before') });
  rollout('missing', [row], { cwd: undefined });
  for (const source of ['exec', 'mcp', 'unknown', { subagent: { thread_spawn: {} } }, { subagent: 'review' }]) rollout(`hidden${++count}`, [row], { source });
  rollout('child', [row], { thread_source: 'subagent' });
  rollout('parented', [row], { parent_thread_id: 'active' });
  rollout('me', [row]);
  rollout('recent', [said('12-27T11:55', 'a', 'Later.')]);
  writeFileSync(join(codex, 'session_index.jsonl'), ['Earlier', 'Final\nname'].map((thread_name) => JSON.stringify({ id: 'active', thread_name })).join('\n'));
  const found = await find({ thread: 'me' });
  assert.deepEqual(ids(found), ['active', 'archived']);
  assert.equal(found.open, 2);
  assert.deepEqual(ids(await find({ codexSession: 'me', from: [join(top, 'before')] })), ['active', 'archived', 'before']);
  assert.deepEqual(ids(await find({ since: '2026-10-02' })), []);
  env.CODEX_THREAD_ID = 'me';
  const overview = run().stdout;
  assert.match(overview, /exec or mcp left out: 2/);
  assert.match(overview, /subagent chats left out: 4/);
  assert.match(overview, /unknown sources left out: 1/);
  assert.match(overview, /unknown first line.*missing/);
  assert.doesNotMatch(overview, /Not understood/);
  run('next');
  assert.match(batch(), /=== CHAT active: Final name\nagent: codex\ndate: .*\nbranch: work/);
  assert.match(batch(), /=== CHAT archived: no title\nagent: codex\ndate: .*\nbranch: none/);
  assert.doesNotMatch(batch(), /=== CHAT (me|outside|before|missing|hidden|child)/);
  const elsewhere = join(top, 'moved');
  rollout('moved', [row], {}, { home: elsewhere });
  assert.match(run('--codex', elsewhere).stdout, /Codex: 1 chat /);
}));

test('only completed speech is handed over, once per turn, even for identical replies and changes of format', () => inProject(({ rollout, run, batch }) => {
  rollout('speech', [
    event('10-01T09:00', 'task_started', { turn_id: 'first' }),
    event('10-01T09:01', 'user_message', { message: 'Old form.', images: ['HIDDEN'] }),
    event('10-01T09:02', 'agent_message', { message: 'Earlier answer.' }),
    event('10-01T09:03', 'task_complete', { last_agent_message: 'HIDDEN' }),
    event('10-01T10:00', 'task_started', { turn_id: 'next' }),
    raw('message', { role: 'user', content: [{ type: 'input_text', text: 'HIDDEN' }] }),
    raw('message', { role: 'assistant', content: [{ type: 'output_text', text: 'HIDDEN' }] }),
    event('10-01T10:00', 'user_message', { message: 'HIDDEN' }),
    event('10-01T10:00', 'agent_message', { message: 'HIDDEN' }),
    said('10-01T10:01', 'item-1', 'Yes.'),
    item('10-01T10:02', { type: 'AgentMessage', id: 'item-2', phase: 'commentary', content: [{ type: 'Text', text: 'Again?' }] }),
    said('10-01T10:03', 'item-3', 'Yes.'),
    item('10-01T10:04', { type: 'Plan', id: 'plan', text: 'Try again.' }),
    said('10-01T10:05', 'item-4', 'Implement the plan.'),
    item('10-01T10:06', { type: 'UserMessage', content: [{ type: 'image', url: 'HIDDEN' }, { type: 'local_image', path: 'HIDDEN' }, { type: 'text', text: 'See these.' }] }),
    replied('10-01T10:07', 'item-5', 'Finished.'),
    ...['Reasoning', 'CommandExecution', 'FileChange', 'SubAgentActivity', 'ContextCompaction', 'McpToolCall', 'Extension', 'CollabAgentToolCall'].map((type) => item('10-01T10:08', { type, text: 'HIDDEN' })),
    ...['developer', 'system'].map((role) => raw('message', { role, content: [{ type: 'input_text', text: 'HIDDEN' }] })),
    ...['# AGENTS.md instructions for HIDDEN', '<environment_context>HIDDEN</environment_context>', '<turn_aborted>HIDDEN</turn_aborted>', '<subagent_notification>HIDDEN</subagent_notification>', '<skill>HIDDEN</skill>'].map((text) => raw('message', { role: 'user', content: [{ type: 'input_text', text }] })),
    raw('agent_message', { text: 'HIDDEN' }),
    raw('reasoning', { summary: 'HIDDEN' }),
    { type: 'compacted', payload: { message: 'HIDDEN', replacement_history: [said('10-01T09:00', 'u', 'HIDDEN')] } },
    event('10-01T10:09', 'task_complete', { last_agent_message: 'HIDDEN' }),
    event('10-01T10:10', 'user_message', { message: 'One more.' }),
    event('10-01T10:11', 'user_message', { message: 'One more.' }),
    item('10-01T10:12', { type: 'Plan', text: 'A second plan.' }),
  ]);
  assert.doesNotMatch(run('next').stdout, /Not understood/);
  assert.doesNotMatch(batch(), /HIDDEN|approved/);
  assert.deepEqual([...batch().matchAll(/^(USER|AGENT) .*\n((?:  .*\n)+)/gm)].map(([, who, text]) => `${who}: ${text.trim().replace(/\n  /g, ' ')}`), [
    'USER: [a picture, not shown here] Old form.', 'AGENT: Earlier answer.', 'USER: Yes.', 'AGENT: Again?', 'USER: Yes.',
    'AGENT: [plan] Try again.', 'USER: Implement the plan.', 'USER: [2 pictures, not shown here] See these.', 'AGENT: Finished.',
    'USER: One more.', 'USER: One more.', 'AGENT: [plan] A second plan.',
  ]);
}));

test('repeated item numbers are local to each Codex thread and a copied fork only adds its own events', () => inProject(async ({ rollout, find, run, portion, batch }) => {
  const rows = [said('10-01T10:00', 'item-1', 'Yes.'), replied('10-01T10:01', 'item-2', 'Noted.')];
  rollout('a', rows, { cli_version: '0.119.0' });
  rollout('b', rows, { cli_version: '0.148.0' });
  const first = (await find()).chats.flatMap((chat) => chat.messages.map(({ id }) => id));
  assert.equal(new Set(first).size, 4);
  assert.deepEqual(first, ['codex:a:item-1', 'codex:a:item-2', 'codex:b:item-1', 'codex:b:item-2']);
  run('next');
  assert.equal(batch().match(/Yes\./g).length, 2);
  run('done', portion());
  rollout('fork', [...rows, said('10-04T10:00', 'item-3', 'New.')], { forked_from_id: 'a' });
  rollout('linked', [said('10-05T10:00', 'item-1', 'Linked.')], { forked_from_id: 'b', history_base: { thread_id: 'b', end_ordinal_exclusive: 3 } });
  rollout('copied', [said('10-06T11:00', 'item-1', 'HIDDEN', { thread_id: 'a' }), said('10-06T11:01', 'item-2', 'Continued.')], { forked_from_id: 'a' });
  for (const args of [[], ['--since', '2026-10-03']]) {
    run('next', ...args);
    assert.deepEqual(batch().match(/^  .*/gm), ['  New.', '  Linked.', '  Continued.']);
  }
  run('done', portion());
  assert.match(run('next').stdout, /Nothing left/);
}));

test('the beginning of a fork copied together with the first line of its parent comes once', () => inProject(async ({ root, rollout, find, run }) => {
  // Codex writes the copy anew, so its times are those of the fork; events of this kind have no id.
  const turn = (at, id, ...words) => [
    event(at, 'task_started', { turn_id: id }),
    ...words.map((message, i) => event(at, i % 2 ? 'agent_message' : 'user_message', { message })),
    event(at, 'task_complete', { turn_id: id }),
  ];
  const meta = (id) => ({ type: 'session_meta', payload: { id, cwd: root, source: 'cli' } });
  rollout('a', [...turn('10-01T10:00', 'one', 'Yes.', 'Noted.'), ...turn('10-01T11:00', 'two', 'First wording.')]);
  // A fork from before the second turn, which the person then wrote in other words.
  rollout('b', [meta('a'), ...turn('10-02T10:00', 'one', 'Yes.', 'Noted.'), ...turn('10-02T11:00', 'three', 'Second wording.')], { forked_from_id: 'a' });
  rollout('c', [meta('b'), meta('a'), ...turn('10-03T10:00', 'one', 'Yes.', 'Noted.'), ...turn('10-03T10:00', 'three', 'Second wording.'), ...turn('10-03T11:00', 'four', 'Yes.')], { forked_from_id: 'b' });
  // The same with the numbers the lines had in the parent.
  rollout('d', [meta('a'), ...turn('10-04T10:00', 'one', 'Yes.', 'Noted.')].map((row, ordinal) => ({ ordinal, ...row })).concat(turn('10-04T11:00', 'five', 'Last.')), { forked_from_id: 'a' });
  const words = async () => Object.fromEntries((await find()).chats.map(({ id, messages }) => [id, messages.map(({ text }) => text)]));
  assert.deepEqual(await words(), { a: ['Yes.', 'Noted.', 'First wording.'], b: ['Second wording.'], c: ['Yes.'], d: ['Last.'] });
  assert.doesNotMatch(run().stdout, /copied beginning/);
  // Without the ids of turns nothing tells the copy from new words, and that is said.
  rollout('old', [event('10-05T10:00', 'user_message', { message: 'Old.' })]);
  rollout('old-fork', [meta('old'), event('10-06T10:00', 'user_message', { message: 'Old.' })], { forked_from_id: 'old' });
  assert.match(run().stdout, /Codex chat old-fork: the copied beginning was not recognized/);
}));

test('a revert keeps only the retained prefix and later messages, even with an archived base', () => inProject(({ rollout, run, batch }) => {
  const id = '11111111-1111-1111-1111-111111111111';
  const second = '22222222-2222-2222-2222-222222222222';
  rollout(id, [said('10-01T10:00', 'a', 'Original.'), replied('10-01T10:01', 'b', 'HIDDEN')], {}, { archived: true });
  rollout(id, [said('10-01T10:02', 'c', 'Replacement.')], { history_base: { thread_id: id, end_ordinal_exclusive: 2 } }, { name: `${id}-${second}` });
  rollout('rollback', [
    event('10-02T10:00', 'task_started', { turn_id: 'old' }), said('10-02T10:00', 'item-1', 'HIDDEN'),
    event('10-02T10:01', 'task_complete'), event('10-02T10:02', 'thread_rolled_back', { num_turns: 1 }),
    said('10-02T10:03', 'item-2', 'Kept.'),
  ]);
  run('next');
  assert.deepEqual(batch().match(/^  .*/gm), ['  Original.', '  Replacement.', '  Kept.']);
}));

test('a rollback in old Codex chats counts each user message as a turn without starts or turn ids', () => inProject(async ({ rollout, find }) => {
  const first = [
    event('10-01T09:00', 'user_message', { message: 'Keep.' }),
    event('10-01T09:01', 'agent_message', { message: 'OK.' }),
  ];
  const second = [
    event('10-01T09:02', 'user_message', { message: 'Undo.' }),
    event('10-01T09:03', 'agent_message', { message: 'OK too.' }),
  ];
  rollout('one', [...first, ...second, event('10-01T09:04', 'thread_rolled_back', { num_turns: 1 })], { cli_version: '0.98.0' });
  rollout('two', [
    ...first, ...second,
    event('10-01T09:04', 'user_message', { message: 'Undo this too.' }),
    event('10-01T09:05', 'agent_message', { message: 'Done.' }),
    event('10-01T09:06', 'thread_rolled_back', { num_turns: 2 }),
    event('10-01T09:07', 'user_message', { message: 'Continue.' }),
  ], { cli_version: '0.80.0' });
  const { chats } = await find();
  assert.deepEqual(chats.map(({ id, messages }) => [id, ...messages.map(({ text }) => text)]), [
    ['one', 'Keep.', 'OK.'],
    ['two', 'Keep.', 'OK.', 'Continue.'],
  ]);
}));

test('a rollback without turn ids counts both forms of the same user message once', () => inProject(async ({ rollout, find }) => {
  rollout('copies', [
    event('10-01T09:00', 'user_message', { message: 'First.' }),
    said('10-01T09:00', 'item-1', 'First.'),
    replied('10-01T09:01', 'item-2', 'OK.'),
    event('10-01T09:02', 'user_message', { message: 'Second.' }),
    said('10-01T09:02', 'item-3', 'Second.'),
    event('10-01T09:03', 'thread_rolled_back', { num_turns: 1 }),
  ]);
  const { chats } = await find();
  assert.deepEqual(chats.flatMap((chat) => chat.messages.map(({ id }) => id)), ['codex:copies:item-1', 'codex:copies:item-2']);
}));

test('a start or a turn id keeps words typed during work in the same turn for rollback', () => inProject(async ({ rollout, find }) => {
  for (const name of ['task_started', 'turn_started', 'id']) {
    const start = (at) => name === 'id' ? [] : [event(at, name)];
    const user = (at, turn, message) => event(at, 'user_message', { message, turn_id: name === 'id' ? turn : undefined });
    rollout(name, [
      ...start('10-01T09:00'), user('10-01T09:01', 'first', 'Keep.'),
      ...start('10-01T09:02'), user('10-01T09:03', 'second', 'Undo.'),
      event('10-01T09:04', 'agent_message', { message: 'Working.' }),
      event('10-01T09:05', 'user_message', { message: 'One more thing.' }),
      event('10-01T09:06', 'task_complete'),
      event('10-01T09:07', 'thread_rolled_back', { num_turns: 1 }),
    ]);
  }
  const { chats } = await find();
  assert.equal(chats.length, 3);
  for (const chat of chats) assert.deepEqual(chat.messages.map(({ text }) => text), ['Keep.'], chat.id);
}));

test('a rollback counts real turns even when raw messages follow task_complete', () => inProject(({ rollout, run, batch }) => {
  rollout('undo', [
    event('10-01T09:00', 'task_started', { turn_id: 'one' }),
    said('10-01T09:01', 'item-1', 'Keep this.'),
    event('10-01T09:02', 'task_complete'),
    event('10-01T09:03', 'task_started', { turn_id: 'two' }),
    said('10-01T09:04', 'item-2', 'Undone.'),
    replied('10-01T09:05', 'item-3', 'Undone too.'),
    event('10-01T09:06', 'task_complete'),
    raw('message', { role: 'user', content: [{ type: 'input_text', text: 'HIDDEN' }] }),
    event('10-01T09:07', 'thread_rolled_back', { num_turns: 1 }),
    said('10-01T09:08', 'item-4', 'Start again.'),
  ]);
  run('next');
  assert.deepEqual(batch().match(/^  .*/gm), ['  Keep this.', '  Start again.']);
}));

test('a rollback counts only the turns with words of the person, and a late end of an older turn ends no other', () => inProject(async ({ rollout, find }) => {
  const kept = [event('10-01T09:00', 'task_started', { turn_id: 'one' }), event('10-01T09:01', 'user_message', { message: 'Keep.' })];
  const end = (at, id) => event(at, 'task_complete', { turn_id: id });
  const undone = [event('10-01T09:03', 'task_started', { turn_id: 'two' }), event('10-01T09:04', 'user_message', { message: 'Undo.' })];
  const back = event('10-01T09:09', 'thread_rolled_back', { num_turns: 1 });
  const reply = (at, message, id) => event(at, 'agent_message', { message, turn_id: id });
  rollout('compacted', [...kept, end('10-01T09:02', 'one'), ...undone, end('10-01T09:05', 'two'), event('10-01T09:06', 'task_started', { turn_id: 'three' }), event('10-01T09:07', 'context_compacted'), end('10-01T09:08', 'three'), back]);
  rollout('late-end', [...kept, ...undone, end('10-01T09:05', 'one'), reply('10-01T09:06', 'Undone too.', 'two'), end('10-01T09:07', 'two'), back]);
  rollout('late-reply', [...kept, ...undone, reply('10-01T09:05', 'Late.', 'one'), reply('10-01T09:06', 'Undone too.', 'two'), end('10-01T09:07', 'two'), back]);
  const { chats } = await find();
  assert.deepEqual(Object.fromEntries(chats.map(({ id, messages }) => [id, messages.map(({ text }) => text)])), {
    compacted: ['Keep.'], 'late-end': ['Keep.'], 'late-reply': ['Keep.', 'Late.'],
  });
}));

test('ordinary headings, markup and request templates keep all the words of the person', () => inProject(async ({ rollout, find }) => {
  const messages = [
    '# Plan:\nUse two steps.',
    '# Project context\nA new site.',
    '<div> is not centred',
    '<b>No</b> PayPal',
    'Use this template:\n## My request\nfoo',
    '## My request\nKeep the heading.',
    '# AGENTS.md instructions are too long.\nShorten them.',
    'Explain <in-app-browser-context>here</in-app-browser-context>\n## My request\nKeep this too.',
  ];
  rollout('ordinary', messages.map((text, i) => said('10-01T09:00', `item-${i}`, text)));
  const [chat] = (await find()).chats;
  assert.deepEqual(chat.messages.map(({ text }) => text), messages);
  assert.equal(chat.skipped, 0);
  assert.ok(chat.messages.every(({ who, id }) => who === 'USER' && !id.endsWith('?')));
}));

test('the in-app browser context before a request leaves a complete Codex message', () => inProject(async ({ rollout, find, run }) => {
  rollout('browser', [
    said('10-01T09:00', 'item-1', '<in-app-browser-context tab="one">\nHIDDEN\n</in-app-browser-context>\n\n## My request:\nFirst.'),
    said('10-01T09:01', 'item-2', '<in-app-browser-context>HIDDEN</in-app-browser-context>\r\n## My request for Codex:\r\nSecond.'),
  ], { cli_version: '0.154.0' });
  const [chat] = (await find()).chats;
  assert.deepEqual(chat.messages.map(({ id, text }) => [id, text]), [
    ['codex:browser:item-1', 'First.'], ['codex:browser:item-2', 'Second.'],
  ]);
  assert.equal(chat.skipped, 0);
  assert.doesNotMatch(run('next').stdout, /Not understood/);
}));

test('desktop context stays out of requests, pasted content is marked, and a voice handoff keeps only the transcript', () => inProject(({ rollout, run, batch }) => {
  const messages = [
    '# Files mentioned by the user:\n\n## HIDDEN: /HIDDEN\n\n## My request for Codex:\nFirst.',
    '# Files mentioned by the user\r\n## HIDDEN\r\n## My request:\r\nSecond.',
    '# In app browser:\n- HIDDEN\n- HIDDEN\n\n## My request for Codex:\nThird.',
    `# Files pasted by the user:\n\n## HIDDEN\n\n${'p'.repeat(3100)}HIDDEN\n\n## My request:\nFourth.`,
    `# Files pasted by the user:\n\n${'p'.repeat(2990)} ghp_HIDDEN0123456789abcd\n\n## My request:\nAnother file.`,
    '# Files pasted by the user:\n## HIDDEN: /HIDDEN\n## My request:\nFifth.',
    '# Files pasted by the user:\n\n## HIDDEN\nLog.\n## My request for Codex:\nNot mine.\n\n## My request for Codex:\nSixth.',
    '# Files mentioned by the user:\n## HIDDEN: /HIDDEN\n## My request:\nSeventh.\n## My request:\nStill seventh.',
    '<realtime_delegation>\n  <input>HIDDEN</input>\n  <transcript_delta>user: A &amp; B\nassistant: Both?\nuser: Both.</transcript_delta>\n</realtime_delegation>',
    '<realtime_delegation><source>transcript_tail_flush</source><input>HIDDEN</input><transcript_delta>assistant: Done.</transcript_delta></realtime_delegation>',
    '<realtime_delegation><input>HIDDEN</input></realtime_delegation>',
    '<future_context>Uncertain.</future_context>',
    '# New tool context:\nMore context.\n## My request:\nStill mine.',
    '# Files mentioned by the user:\nHIDDEN',
    '# AGENTS.md instructions for HIDDEN\n<INSTRUCTIONS>HIDDEN</INSTRUCTIONS>',
    '<environment_context>HIDDEN</environment_context>',
    '<subagent_notification>HIDDEN</subagent_notification>',
    '<heartbeat>HIDDEN</heartbeat>',
  ];
  rollout('wrapped', [
    ...messages.map((text, index) => said('10-01T09:00', `item-${index}`, text)),
    item('10-01T09:01', { type: 'UserMessage', id: 'mixed', content: [
      { type: 'text', text: '<environment_context>HIDDEN</environment_context>' },
      { type: 'text', text: 'My words.' },
      { type: 'text', text: '<subagent_notification>HIDDEN</subagent_notification>' },
    ] }),
  ]);
  assert.match(run('next').stdout, /Not understood: 4 lines in 1 chat \(wrapped\)/);
  const text = batch();
  assert.doesNotMatch(text, /HIDDEN/);
  assert.match(text, /\[unknown wrapper, may not be the person's own words\]\n  <future_context>Uncertain\.<\/future_context>/);
  assert.match(text, /\[unknown wrapper, may not be the person's own words\]\n  # New tool context:\n  More context\.\n  ## My request:\n  Still mine\./);
  for (const word of ['First.', 'Second.', 'Third.', 'Fourth.', 'Fifth.', 'Still mine.', 'Another file.', 'My words.']) assert.ok(text.includes(word));
  assert.match(text, /pasted, not the person's own words:[p\s]+… cut/);
  assert.match(text, /\[a pasted file, not shown here\]/);
  assert.match(text, /\[pasted, not the person's own words: Log\.\s+Not mine\.\]\n  Sixth\./);
  assert.match(text, /USER .*\n  Seventh\.\n  ## My request:\n  Still seventh\./);
  assert.match(text, /USER .*\n  A & B\n\nAGENT .*\n  Both\?\n\nUSER .*\n  Both\.\n\nAGENT .*\n  Done\./);
}));

test('questions, secret answers and shell input are distinguished from arbitrary tool output', () => inProject(({ codex, rollout, run, batch }) => {
  const reply = { questionItemId: 'q', question: 'How many?', answer: 'Three.' };
  const asyncReply = (v) => `<send_user_message_question_reply>\n${JSON.stringify(v)}\n</send_user_message_question_reply>`;
  const output = JSON.stringify({ answers: { q: { answers: ['Once', 'Twice'] }, hidden: { answers: ['HIDDEN'] } } });
  rollout('answers', [
    said('10-01T09:01', 'one', asyncReply(reply)),
    said('10-01T09:02', 'many', asyncReply([{ ...reply, answer: 'Four.' }, { ...reply, answer: 'Five.' }])),
    said('10-01T09:03', 'private', asyncReply({ ...reply, answer: 'HIDDEN', isSecret: true })),
    raw('function_call', { namespace: 'mcp__example', name: 'request_user_input', call_id: 'fake', arguments: JSON.stringify({ questions: [{ id: 'q', question: 'HIDDEN' }] }) }),
    raw('function_call_output', { call_id: 'fake', output }),
    raw('function_call', { name: 'request_user_input', call_id: 'call', arguments: JSON.stringify({ questions: [{ id: 'q', question: 'How often?' }, { id: 'hidden', question: 'HIDDEN', isSecret: true }] }) }),
    raw('function_call_output', { call_id: 'other', output }),
    raw('function_call_output', { call_id: 'call', output }),
    raw('function_call_output', { call_id: 'call', output }),
    raw('message', { role: 'user', content: [{ type: 'input_text', text: '<user_shell_command>\n<command>\nnpm test\n</command>\n<result>HIDDEN</result>\n</user_shell_command>' }] }),
    replied('10-01T10:01', 'final', 'password: secret123'),
    said('10-01T10:02', 'key', 'Bearer token0000000000000'),
  ], { git: { branch: 'private\nUSER forged' } });
  writeFileSync(join(codex, 'session_index.jsonl'), JSON.stringify({ id: 'answers', thread_name: 'password: secret123' }));
  assert.doesNotMatch(run('next').stdout, /Not understood/);
  const text = batch();
  assert.doesNotMatch(text, /HIDDEN|secret123|token000|^USER forged/m);
  assert.match(text, /=== CHAT answers: password: \[secret removed\]/);
  assert.match(text, /Bearer \[secret removed\]/);
  assert.deepEqual(text.match(/(?:Three|Four|Five)\./g), ['Three.', 'Four.', 'Five.']);
  assert.equal(text.match(/Once, Twice/g).length, 1);
  assert.match(text, /\[answer to the agent's question "How often\?"\] Once, Twice/);
  assert.match(text, /\[command the person ran: npm test\]/);
}));

test('an imported Claude conversation is counted once, even with a later sync and after the original disappears', () => inProject(({ claude, codex, root, chat, rollout, run, batch, portion }) => {
  chat('-p', 'original', root, user('10-01T09:00', 'Original.'));
  const start = (turn_id) => event('10-01T10:00', 'task_started', { turn_id });
  rollout('imported', [
    start('external-import-turn-1'), event('10-01T10:00', 'user_message', { message: 'Original.' }),
    event('10-01T10:01', 'agent_message', { message: '<EXTERNAL SESSION IMPORTED>' }),
    event('10-01T10:01', 'task_complete'), start('external-import-turn-2'), said('10-01T10:02', 'item-1', 'HIDDEN'),
    start('native'), said('10-01T10:03', 'item-2', 'Continuation.'),
  ]);
  rollout('ledger', [said('10-01T10:00', 'copied', 'HIDDEN'), start('own'), replied('10-01T11:00', 'new', 'Later.')]);
  writeFileSync(join(codex, 'external_agent_session_imports.json'), JSON.stringify({ records: [{ imported_thread_id: 'ledger', source_path: 'missing' }] }));
  rollout('marker', [said('10-01T09:00', 'first', 'HIDDEN'), replied('10-01T10:00', 'last', '<EXTERNAL SESSION IMPORTED>')]);
  assert.match(run().stdout, /imported history: 3/);
  assert.doesNotMatch(run('next').stdout, /imported history/);
  assert.deepEqual(batch().match(/^  .*/gm), ['  Original.', '  Continuation.', '  Later.']);
  run('done', portion());
  rmSync(join(claude, 'projects', '-p', 'original.jsonl'));
  assert.match(run('next').stdout, /Nothing left/);
  assert.match(run().stdout, /even if the original is gone/);
}));

test('expected Codex exclusions are overview notes and only failures are repeated by next', () => inProject(({ rollout, run, portion }) => {
  const row = said('10-01T09:00', 'item-1', 'Keep this.');
  rollout('read', [row]);
  rollout('helper', [row], { source: { subagent: 'review' } });
  for (const source of ['exec', 'mcp']) rollout(source, [row], { source });
  rollout('import', [event('10-01T09:00', 'task_started', { turn_id: 'external-import-turn-1' }), row]);
  const notes = /subagent chats|exec or mcp|imported history/;
  const first = run('next').stdout;
  run('done', portion());
  const overview = run().stdout;
  assert.match(overview, /subagent chats left out: 1/);
  assert.match(overview, /exec or mcp left out: 2/);
  assert.match(overview, /imported history: 1/);
  assert.match(overview, /All of them are recorded\./);
  assert.doesNotMatch(first, notes);
  assert.equal(run('next').stdout.trim(), 'Nothing left to record.');
  rollout('broken', ['{"truncated"']);
  assert.match(run().stdout, /All that could be read of them is recorded\./);
  const next = run('next').stdout;
  assert.match(next, /Not understood: 1 line in 1 chat \(broken\)/);
  assert.doesNotMatch(next, notes);
}));

test('an existing Claude ledger still holds, and after the upgrade both agents share one chronological cutoff', () => inProject(({ root, chat, rollout, run, whole, batch, portion }) => {
  const folder = join(root, WORK);
  mkdirSync(folder, { recursive: true });
  const id = 'old-uuid';
  const name = createHash('sha256').update(id).digest('hex').slice(0, 8);
  writeFileSync(join(folder, `${name}.recorded.json`), JSON.stringify([id]));
  chat('-p', 'claude', root, user('10-01T08:00', 'Before the upgrade.', { uuid: id }), user('10-03T08:00', `second. ${'b'.repeat(460)}`), agent('10-05T08:00', `fourth. ${'d'.repeat(460)}`));
  rollout('codex', [said('10-06T08:00', id, `first. ${'a'.repeat(460)}`, { completed_at_ms: Date.parse('2026-10-02T08:00Z') }), replied('10-04T08:00', 'item-2', `third. ${'c'.repeat(460)}`)]);
  assert.match(run().stdout, /Claude Code: 1 chat .*Codex: 1 chat .*\nFirst run with Codex/);
  run('next', '--budget', '1000');
  assert.deepEqual(batch().match(/(first|second|third|fourth)\./g), ['first.', 'second.']);
  assert.doesNotMatch(batch(), /Before the upgrade/);
  assert.match(whole(), /BEFORE, USER/);
  assert.deepEqual(batch().match(/^agent: .*/gm), ['agent: codex', 'agent: claude']);
  run('done', portion());
  assert.doesNotMatch(run().stdout, /First run with Codex/);
  run('next', '--budget', '1000');
  assert.deepEqual(batch().match(/(first|second|third|fourth)\./g), ['third.', 'fourth.']);
  assert.match(whole(), /BEFORE, USER .*\n  first\./);
  run('done', portion());
  assert.match(run('next').stdout, /Nothing left/);
  assert.equal(readFileSync(join(folder, `${name}.recorded.json`), 'utf8'), JSON.stringify([id]));
}));

test('the first run with Codex is announced until a run hands over a portion, also one of Claude Code alone', () => inProject(({ root, chat, rollout, run, batch, portion }) => {
  chat('-p', 'claude', root, user('10-01T08:00', `first. ${'a'.repeat(900)}`), user('10-02T08:00', `second. ${'b'.repeat(900)}`));
  run('next', '--budget', '1000');
  run('done', portion());
  rollout('codex', [said('10-03T08:00', 'item-1', `third. ${'c'.repeat(900)}`)]);
  assert.match(run().stdout, /First run with Codex/);
  assert.match(run().stdout, /First run with Codex/);
  run('next', '--budget', '1000');
  assert.deepEqual(batch().match(/^agent: .*/gm), ['agent: claude']);
  run('done', portion());
  assert.doesNotMatch(run().stdout, /First run with Codex/);
}));

test('what Codex keeps for itself is not reported as not understood', () => inProject(async ({ rollout, find }) => {
  rollout('own', [said('10-01T10:00', 'item-1', 'Hello.'), event('10-01T10:01', 'thread_goal_updated'), event('10-01T10:01', 'raw_response_completed'), raw('configuration_update'), raw('context_compaction')]);
  assert.equal((await find()).chats[0].skipped, 0);
}));

test('damaged and unknown Codex rows are named even when no conversation could be recovered', () => inProject(({ codex, rollout, run, batch, portion }) => {
  const parts = (type) => item('10-01T10:00', { type: 'UserMessage', id: 'item-1', content: [{ type: 'text', text: 'Visible.' }, { type, text: 'Later.' }] });
  rollout('partial', [parts('future'), '{"truncated"', { type: 'future', payload: {} }, { ...said('10-01T10:01', 'bad', 'HIDDEN'), timestamp: 'invalid' }]);
  rollout('empty', [item('10-01T11:00', { type: 'Unknown' }), raw('message', { role: 'user', content: [{ type: 'input_text', text: 'HIDDEN' }] })]);
  writeFileSync(join(codex, 'session_index.jsonl'), '{');
  writeFileSync(join(codex, 'external_agent_session_imports.json'), '{}');
  const overview = run().stdout;
  assert.match(overview, /session_index.jsonl/);
  assert.match(overview, /import ledger/);
  assert.match(overview, /Not understood: 6 lines in 2 chats \(partial, empty\)/);
  assert.match(run('next').stdout, /Not understood: 6 lines/);
  assert.match(batch(), /Visible\./);
  assert.doesNotMatch(batch(), /Later|HIDDEN/);
  run('done', portion());
  assert.match(run('next').stdout, /Nothing left[\s\S]*Not understood: 6 lines/);
  rollout('partial', [parts('text')]);
  run('next');
  assert.match(batch(), /Visible\.\n  Later\./);
}));

// A single raw block in a Zstd frame. Even an old Node without zstd can make the test files.
function compressed(file) {
  const bytes = readFileSync(file);
  const header = Buffer.from([0x28, 0xb5, 0x2f, 0xfd, 0xa0, 0, 0, 0, 0, 0, 0, 0]);
  header.writeUInt32LE(bytes.length, 5);
  header.writeUIntLE((bytes.length << 3) | 1, 9, 3);
  writeFileSync(`${file}.zst`, Buffer.concat([header, bytes]));
}

test('both forms of a rollout are read once, with a retry when compression wins the race', () => inProject(async ({ rollout, run, batch, portion }) => {
  const readable = zlib.createZstdDecompress || spawnSync('zstd', ['--version']).status === 0;
  const file = rollout('plain', [said('10-01T10:00', 'msg', 'Plain.')]);
  writeFileSync(`${file}.zst`, 'HIDDEN');
  const other = rollout('packed', [said('10-01T10:01', 'msg', 'Packed.')], {}, { archived: true });
  compressed(other);
  rmSync(other);
  const damaged = rollout('broken', [said('10-01T10:02', 'msg', 'HIDDEN')]);
  writeFileSync(`${damaged}.zst`, 'bad frame');
  rmSync(damaged);
  const result = run('next');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(batch().match(/Plain\./g).length, 1);
  assert.doesNotMatch(batch(), /HIDDEN/);
  if (readable) {
    assert.match(batch(), /Packed\./);
    assert.match(result.stdout, /1 file could not be read .*broken/);
    const records = [];
    await readRollout(other, (line) => records.push(JSON.parse(line)));
    assert.equal(records.length, 2);
    assert.equal(records[0].payload.id, 'packed');
  } else assert.match(result.stdout, /2 compressed files not read/);
  run('done', portion());
  assert.match(run().stdout, /All that could be read of them is recorded/);
  assert.match(run('next').stdout, /Nothing left to record from the messages read/);
  const lines = [];
  await assert.rejects(readRollout(`${damaged}.missing`, () => true), { code: 'ENOENT' });
  const fresh = rollout('fresh', [said('10-01T10:03', 'other', 'Again.')]);
  await readRollout(`${fresh}.zst`, (line) => {
    lines.push(JSON.parse(line));
    return false;
  });
  assert.deepEqual(lines.map((row) => row.type), ['session_meta']);
}));

test('a rollout is closed when its reading ends, also before its end, so it can be removed or replaced', () => inProject(async ({ rollout }) => {
  const file = rollout('long', [said('10-01T10:00', 'one', 'x'.repeat(500000))]);
  // The system gives out the lowest free number, so the same one again means that nothing was left open.
  const free = () => {
    const fd = openSync(file, 'r');
    closeSync(fd);
    return fd;
  };
  const before = free();
  for (const whole of [false, true]) {
    await readRollout(file, () => whole);
    assert.equal(free(), before);
  }
}));

test('when no decoder is available the count covers every project and plain chats are still read', () => inProject(({ root, env, rollout, run, batch }) => {
  env.PATH = root;
  rollout('plain', [said('10-01T10:00', 'one', 'Readable.')]);
  for (const [i, cwd] of [root, root + '-other'].entries()) {
    const file = rollout(`compressed${i}`, [said('10-01T10:01', 'two', 'With Zstd.')], { cwd });
    compressed(file);
    rmSync(file);
  }
  const overview = run();
  const next = run('next');
  for (const result of [overview, next]) {
    assert.equal(result.status, 0, result.stderr);
    if (!zlib.createZstdDecompress) assert.match(result.stdout, /2 compressed files not read \(any project\).*Node 22\.15\+ or 24/);
    else assert.doesNotMatch(result.stdout, /compressed files not read|could not be read/i);
  }
  assert.match(batch(), /Readable\./);
  assert.equal(batch().includes('With Zstd.'), Boolean(zlib.createZstdDecompress));
}));
