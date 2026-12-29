// Tests of the script that hands over earlier chats: node --test test/chats.test.mjs

import assert from 'node:assert/strict';
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, closeSync, cpSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import * as zlib from 'node:zlib';

import { findChats, localDate } from '../template/docs/memory/_tools/chats.mjs';
import { readRollout } from '../template/docs/memory/_tools/codex.mjs';
import { commands } from '../template/docs/memory/_tools/opencode.mjs';
import { check } from '../template/docs/specs/_tools/check.mjs';

const KIT = resolve(dirname(fileURLToPath(import.meta.url)), '../template');
const NOW = Date.parse('2026-12-27T12:00:00Z');
const WORK = 'docs/memory/.import';

// Lines of a chat file as Claude Code writes them, reduced to the fields the script reads.
let count = 0;
const line = (type, at, content, more = {}) => ({ type, uuid: `u${(count += 1)}`, timestamp: `2026-${at}:00.000Z`, gitBranch: 'main', message: { role: type, content }, ...more });
const user = (at, text, more) => line('user', at, text, { origin: { kind: 'human' }, ...more });
const agent = (at, text, more) => line('assistant', at, [{ type: 'thinking', thinking: 'HIDDEN' }, { type: 'text', text }, { type: 'tool_use', id: 't', name: 'Bash', input: { command: 'HIDDEN' } }], more);

// Runs `body` with a project and the chats of each agent next to it. No reader sees real chats, and the real `opencode` is not run.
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
  const env = { ...process.env, CLAUDE_CONFIG_DIR: claude, CLAUDE_CODE_SESSION_ID: '', CODEX_HOME: codex, CODEX_THREAD_ID: '', CODEX_SESSION_ID: '', XDG_DATA_HOME: join(top, 'data'), OPENCODE_SESSION_ID: '' };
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
  // The person has agreed to all the agents, unless a test asks as it stands.
  const agreed = (args) => (args[0] === 'next' && !args.includes('--agents') ? [...args, '--agents', 'claude,codex,opencode'] : args);
  const run = (...args) => ask(...agreed(args));
  const ask = (...args) => {
    const result = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', cwd: tmpdir(), env });
    last = /\.import\/([0-9a-f]{8})\.md: portion \1, /.exec(result.stdout)?.[1] ?? last;
    return result;
  };
  const start = (...args) => new Promise((resolved) => {
    execFile(process.execPath, [script, ...agreed(args)], { cwd: tmpdir(), env }, (error, stdout, stderr) => resolved({ status: error?.code ?? 0, stdout, stderr }));
  });
  const find = (options) => findChats(root, { claude, codex, now: NOW, session: '', thread: '', codexSession: '', opencodeData: join(top, 'data/opencode'), opencodeSession: '', ...options });
  const clean = () => rmSync(top, { recursive: true, force: true });
  try {
    const wait = body({ top, root, claude, codex, env, chat, rollout, run, ask, start, find, portion, batch, whole });
    if (wait) return wait.finally(clean);
  } catch (error) {
    clean();
    throw error;
  }
  clean();
}

const ids = ({ chats }) => chats.map(({ id }) => id);
// The files of the script, without the marks of the agents the person agreed to.
const files = (folder) => readdirSync(folder).filter((name) => !name.endsWith('.asked')).sort();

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
      const found = await findChats(place, { claude, codex, now: NOW, session: '', thread: '', codexSession: '', opencodeData: join(top, 'data/opencode'), opencodeSession: '', from: [join(other, 'before')] });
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
      assert.ok(files(join(root, WORK)).every((name) => name === '.gitignore' || name.endsWith('.recorded.json')));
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
    assert.deepEqual(files(join(root, WORK)), ['.gitignore', `${portion()}.recorded.json`]);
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
    const names = () => files(join(root, WORK)).filter((name) => name !== '.gitignore');
    chat('-p', 'a', root, user('10-01T10:00', 'Private.'));
    run('next');
    const taken = [`${portion()}.md`, `${portion()}.waiting.json`];
    rmSync(join(claude, 'projects', '-p', 'a.jsonl'));
    run('next');
    assert.deepEqual(names(), taken);
    const draft = `${portion()}.md.123.new`;
    writeFileSync(join(root, WORK, draft), 'Private.');
    const past = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
    for (const name of [...taken, draft]) utimesSync(join(root, WORK, name), past, past);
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
  assert.match(run().stdout, /Claude Code: 1 chat .*Codex: 1 chat .*\nFirst run with Codex.*\n.*next --agents claude,codex,/);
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

// Stands in for the `opencode` command: answers from chats.json next to it, 1.x or 2.x by the version there, and notes what it was asked.
const STAND_IN = `
import { appendFileSync, existsSync, fstatSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const here = dirname(fileURLToPath(import.meta.url));
const { version, server = 'stopped', moving = [], chats, page = 2, locked = 0, cut, broken, first = version.startsWith('1.') } = JSON.parse(readFileSync(join(here, 'chats.json'), 'utf8'));
const args = process.argv.slice(2);
appendFileSync(join(here, 'calls'), args.join(' ') + '\\n');
const fail = (text) => { process.stderr.write('\\x1b[91mError: \\x1b[0m' + text + '\\n'); process.exit(1); };
const print = (value) => { process.stdout.write(typeof value === 'string' ? value : JSON.stringify(value)); process.exit(0); };
// 1.x cuts off what it writes to a pipe.
if (!fstatSync(1).isFile()) fail('not a file');
if (args[0] === '--version') print('opencode v' + version);
const turn = (name) => { appendFileSync(join(here, name), '.'); return readFileSync(join(here, name)).length - 1; };
const alone = args.at(-1) === '--standalone';
if (!first && args.join(' ') === 'service status') print(server);
if (!first && alone !== (server === 'stopped')) fail('would start a server that stays');
if (!first && args[0] === 'api') {
  const url = new URL(args[2], 'http://x');
  if (url.pathname.endsWith('/migration/v1')) { const at = moving.length && Math.min(turn('moves'), moving.length - 1); moving[at]?.fail || !moving.length ? fail(moving[at]?.fail ?? 'HTTP 404 Not Found') : print(moving[at]); }
  const at = Number(url.searchParams.get('cursor') ?? 0);
  if (!at && url.searchParams.get('parentID') !== 'null') fail('subagents asked for');
  const data = chats.slice(at, at + page).map(({ info }) => info);
  print({ data, cursor: { previous: null, next: data.length ? String(at + page) : null } });
}
if (first && args.slice(0, 2).join(' ') === 'session list') {
  // One folder can have two names, as a short one on Windows.
  const real = (path) => (existsSync(path) ? realpathSync.native(path) : path);
  const own = chats.filter(({ info }) => real(info.directory).startsWith(real(process.cwd())) || info.projectID === 'everywhere');
  print(own.length ? own.map(({ info }) => ({ id: info.id, title: info.title, directory: info.directory })) : '');
}
const id = first ? args[0] === 'export' && args[1] : args.slice(0, 2).join(' ') === 'session export' && args[2];
const chat = chats.find(({ info }) => info.id === id);
if (!chat) fail('Session not found: ' + id);
if (broken === id) fail('HTTP 503 Service Unavailable');
if (locked && turn('locks') < locked) fail('Unexpected error database is locked');
print(cut === id ? JSON.stringify(chat).slice(0, -20) : chat);
`;

// Puts the stand-in next to the project, and gives its --opencode, a way to change what it answers and what it was asked.
function standIn(top, data) {
  const folder = join(top, 'opencode-cli');
  mkdirSync(folder, { recursive: true });
  const file = join(folder, 'opencode.mjs');
  writeFileSync(file, STAND_IN);
  const set = (more) => {
    data = { ...data, ...more };
    writeFileSync(join(folder, 'chats.json'), JSON.stringify(data));
    for (const name of ['calls', 'moves', 'locks']) rmSync(join(folder, name), { force: true });
  };
  set({});
  return { file, set, calls: () => readFileSync(join(folder, 'calls'), 'utf8').trim().split('\n') };
}

const at = (moment) => Date.parse(`2026-${moment}:00.000Z`);
// A chat of 2.x and its messages.
const second = (id, directory, messages, more = {}) => ({ info: { id: `ses_${id}`, projectID: 'p', title: `Title ${id}`, time: { created: messages[0]?.time.created ?? at('10-01T00:00'), updated: at('12-01T10:00') }, location: { directory }, ...more }, messages });
const m2 = (id, moment, type, data) => ({ id: `msg_${id}`, time: { created: at(moment) }, type, ...data });
const user2 = (id, moment, text, more) => m2(id, moment, 'user', { text, ...more });
const agent2 = (id, moment, text, ...tools) => m2(id, moment, 'assistant', { content: [{ type: 'reasoning', text: 'HIDDEN' }, ...(text ? [{ type: 'text', text }] : []), ...tools] });
const tool2 = (name, state, moment = '10-01T10:30') => ({ type: 'tool', id: 'call', name, state, time: { created: at(moment), completed: at(moment) } });
// The same of 1.x, where the words are in parts.
const first = (id, directory, messages, more = {}) => ({ info: { id: `ses_${id}`, projectID: 'p', title: `Title ${id}`, directory, time: { created: messages[0]?.info.time.created ?? 0, updated: at('12-01T10:00') }, ...more }, messages });
const m1 = (id, moment, role, parts, more) => ({ info: { id: `msg_${id}`, role, time: { created: at(moment), ...(role === 'assistant' ? { completed: at(moment) } : {}) }, ...more }, parts: parts.map((part, index) => ({ id: `prt_${id}_${index}`, ...part })) });
const text1 = (text, more) => ({ type: 'text', text, ...more });
const saidIn = (chat) => chat.messages.map(({ who, text }) => `${who} ${text}`);

test('OpenCode 2.x is asked through its command for the words of the person and the agent only', () => inProject(async ({ top, root, run, find, batch, env }) => {
  const comments = [{ path: 'src/a.ts', selection: { startLine: 5, endLine: 3 }, comment: 'Too slow.' }, { type: 'quote', text: 'Quoted.', comment: 'I agree.' }, { type: 'note', subject: 'the button', comment: 'Too small.' }];
  const { file, set, calls } = standIn(top, { version: '2.7.0', chats: [
    second('one', join(root, 'src'), [
      user2('1', '10-01T10:00', 'Fix it.\nAttached file: `/HIDDEN`\nThe user made the following comment HIDDEN', { metadata: { displayText: 'Fix it.', attachments: [{ name: 'a', mime: 'text/plain', path: '/HIDDEN' }], comments } }),
      agent2('2', '10-01T10:01', 'Which way?', tool2('question', { status: 'completed', input: { questions: [{ question: 'Way?' }, { question: 'HIDDEN' }] }, metadata: { answers: [['A', 'B'], []] } }), tool2('shell', { status: 'completed', input: { command: 'HIDDEN' }, metadata: { answers: [['HIDDEN']] } })),
      agent2('3', '10-01T10:31', '', tool2('shell', { status: 'error', error: { type: 'permission.rejected', message: 'Keep x.' } }, '10-01T10:32'), tool2('shell', { status: 'error', error: { type: 'permission.rejected', message: 'Permission denied: HIDDEN' } })),
      m2('4', '10-01T10:33', 'shell', { command: 'npm test', output: { output: 'HIDDEN' } }),
      ...['synthetic', 'system', 'skill', 'compaction', 'idle', 'agent-switched', 'model-switched'].map((type) => m2(type, '10-01T10:34', type, { text: 'HIDDEN', summary: 'HIDDEN' })),
      user2('5', '10-01T10:35', 'Voice delegation. v2\n{"instruction":"Ship it.","transcript_delta":["HIDDEN"]}'),
      user2('6', '10-01T10:36', 'Look.', { files: [{ mime: 'image/png', data: 'HIDDEN' }, { mime: 'text/plain', data: 'HIDDEN', mention: { text: '@b.txt' } }] }),
      agent2('7', '10-01T10:37', 'token=abc123456789'),
    ]),
    second('sub', root, [user2('8', '10-01T10:00', 'HIDDEN')], { parentID: 'ses_one' }),
    second('far', join(top, 'elsewhere'), [user2('9', '10-01T10:00', 'HIDDEN')]),
    second('gone', join(top, 'before'), [user2('10', '10-01T10:00', 'HIDDEN')]),
    second('recent', root, [user2('11', '12-27T11:55', 'HIDDEN')]),
  ] });
  const found = await find({ opencode: file });
  assert.deepEqual(ids(found), ['one']);
  assert.equal(found.open, 1);
  assert.deepEqual([...found.gone.keys()].sort(), [join(top, 'before'), join(top, 'elsewhere')]);
  assert.equal(found.chats[0].skipped, 0);
  assert.deepEqual(saidIn(found.chats[0]), [
    'USER [a file, not shown here]\nFix it.\n[comment on src/a.ts, lines 3-5] Too slow.\n[pasted, not the person\'s own words: Quoted.]\nI agree.\n[comment on the button] Too small.',
    'AGENT Which way?',
    'USER [answer to the agent\'s question "Way?"] A, B',
    'USER [refused what the agent was about to do, by the person or by a plugin] Keep x.',
    'USER [command the person ran: npm test]',
    'USER [said by voice, in the words of the voice agent] Ship it.',
    'USER [a picture, not shown here]\nLook.',
    'AGENT token=[secret removed]',
  ]);
  // Without a server each call gets one of its own, and none is left running; one that runs is used. Only chats of the project are exported.
  assert.deepEqual(calls().filter((call) => call.startsWith('session')).sort(), ['session export ses_one --standalone', 'session export ses_recent --standalone']);
  set({ server: 'http://127.0.0.1:1' });
  assert.deepEqual(ids(await find({ opencode: file })), ['one']);
  assert.ok(calls().every((call) => !call.includes('--standalone')));
  // The text of a chat does not stay anywhere but in the portion.
  env.TMPDIR = env.TEMP = env.TMP = join(top, 'tmp');
  mkdirSync(env.TMPDIR);
  assert.match(run('--opencode', file).stdout, /OpenCode: 2 chats through .*opencode\.mjs 2\.7\.0\./);
  run('next', '--opencode', file);
  assert.match(batch(), /=== CHAT one: Title one\nagent: opencode\ndate: .*\nbranch: none\npart: whole/);
  // Git may keep a file of its own there.
  assert.deepEqual(readdirSync(env.TMPDIR).filter((name) => name.startsWith('velspek')), []);
}));

test('a chat of OpenCode 1.x reads the same after 2.x took it over, and does not come again', () => inProject(async ({ top, root, run, find, portion }) => {
  const question = { input: { questions: [{ question: 'Which?' }] }, metadata: { answers: [['16']] } };
  const refused = 'The user rejected permission to use this specific tool call with the following feedback: Not that one.';
  const note = 'The user made the following comment regarding line 3 of src/a.ts: Rename it.';
  const { file, set, calls } = standIn(top, { version: '1.19.6', chats: [first('one', root, [
    m1('1', '10-01T10:00', 'user', [text1('Use Postgres.'), text1('HIDDEN', { synthetic: true }), text1('HIDDEN', { ignored: true }), { type: 'file', mime: 'text/plain', source: { text: { value: '@a' } } }, { type: 'agent', name: 'x' }]),
    m1('2', '10-01T10:01', 'assistant', [{ type: 'step-start' }, { type: 'reasoning', text: 'HIDDEN' }, text1('Agreed.'), { type: 'tool', tool: 'question', state: { status: 'completed', output: 'HIDDEN', ...question, time: { start: at('10-01T10:02'), end: at('10-01T10:03') } } }, { type: 'patch' }, { type: 'step-finish' }]),
    m1('3', '10-01T10:04', 'user', [text1('The following tool was executed by the user', { synthetic: true })]),
    m1('4', '10-01T10:04', 'assistant', [{ type: 'tool', tool: 'bash', state: { status: 'completed', input: { command: 'git status' }, output: 'HIDDEN', time: {} } }]),
    m1('5', '10-01T10:05', 'assistant', [{ type: 'tool', tool: 'bash', state: { status: 'error', input: { command: 'HIDDEN' }, error: refused, time: { end: at('10-01T10:06') } } }]),
    m1('6', '10-01T10:07', 'user', [{ type: 'compaction' }]),
    m1('7', '10-01T10:08', 'assistant', [text1('HIDDEN')], { summary: true }),
    m1('8', '10-01T10:09', 'user', [text1(note, { synthetic: true, metadata: { opencodeComment: { path: 'src/a.ts', selection: { startLine: 3, endLine: 3 }, comment: 'Rename it.' } } })]),
    m1('9', '10-01T10:10', 'user', [{ type: 'subtask', prompt: 'HIDDEN' }]),
  ])] });
  const words = ['USER Use Postgres.', 'AGENT Agreed.', 'USER [answer to the agent\'s question "Which?"] 16', 'USER [command the person ran: git status]', 'USER [refused what the agent was about to do] Not that one.'];
  const before = await find({ opencode: file });
  assert.equal(before.chats[0].skipped, 0);
  assert.deepEqual(saidIn(before.chats[0]), [...words, 'USER [comment on src/a.ts, line 3] Rename it.']);
  assert.deepEqual(calls(), ['--version', 'session list --format json --max-count 1000000', 'export ses_one']);
  run('next', '--opencode', file);
  run('done', portion());
  set({ version: '2.7.0', chats: [second('one', root, [
    user2('1', '10-01T10:00', 'Use Postgres.'), m2('1b', '10-01T10:00', 'synthetic', { text: 'HIDDEN' }),
    agent2('2', '10-01T10:01', 'Agreed.', tool2('question', { status: 'completed', ...question }, '10-01T10:03')),
    m2('3', '10-01T10:04', 'synthetic', { text: 'The following tool was executed by the user' }), agent2('4', '10-01T10:04', '', tool2('bash', { status: 'completed', input: { command: 'git status' } })),
    agent2('5', '10-01T10:05', '', tool2('bash', { status: 'error', error: { type: 'tool.execution', message: refused } }, '10-01T10:06')),
    m2('6', '10-01T10:07', 'compaction', {}), m2('8', '10-01T10:09', 'synthetic', { text: note }),
  ])] });
  const after = await find({ opencode: file });
  assert.deepEqual(saidIn(after.chats[0]), saidIn(before.chats[0]));
  assert.deepEqual(after.chats[0].messages.map(({ id }) => id), before.chats[0].messages.map(({ id }) => id));
  assert.deepEqual(after.chats[0].left, []);
}));

test('OpenCode 1.x is asked in the project and in each earlier folder that is still there', () => inProject(async ({ top, root, find }) => {
  mkdirSync(join(top, 'before'));
  const { file } = standIn(top, { version: '1.0.0', chats: [first('here', root, [m1('1', '10-02T10:00', 'user', [text1('Here.')])]), first('old', join(top, 'before'), [m1('2', '10-01T10:00', 'user', [text1('Before.')])]),
    first('tree', join(top, 'trees/app/fix'), [m1('3', '10-01T10:00', 'user', [text1('In a worktree that was removed.')])], { projectID: 'everywhere' })] });
  const found = await find({ opencode: file });
  assert.deepEqual([ids(found), [...found.gone.keys()]], [['here'], [join(top, 'trees/app/fix')]]);
  assert.deepEqual(ids(await find({ opencode: file, from: [join(top, 'before'), join(top, 'trees/app/fix')] })), ['old', 'tree', 'here']);
}));

test('what was taken back in OpenCode is left out, and the beginning of a fork comes once', () => inProject(async ({ top, root, find }) => {
  const words = (n) => [user2(`${n}1`, '10-01T10:00', 'Yes.'), user2(`${n}2`, '10-01T10:01', 'Yes.'), agent2(`${n}3`, '10-01T10:02', 'Done.')];
  // The fork sorts first by its id and is newer; the chat that was forked is the current one.
  const { file, set } = standIn(top, { version: '2.7.0', chats: [
    second('a_fork', root, [...words('b'), user2('b4', '10-01T11:00', 'Another way.')], { time: { created: at('10-01T10:59') } }),
    second('b_empty', root, words('c'), { time: { created: at('10-01T10:58') } }),
    second('main', root, [...words('a'), user2('a4', '10-01T12:00', 'HIDDEN'), agent2('a5', '10-01T12:01', 'HIDDEN')], { revert: { messageID: 'msg_a4' } }),
  ] });
  const found = await find({ opencode: file });
  assert.deepEqual(found.chats.map((chat) => [chat.id, ...saidIn(chat)]), [['main', 'USER Yes.', 'USER Yes.', 'AGENT Done.'], ['a_fork', 'USER Another way.']]);
  assert.match(found.opencode.notes.join(), /fork nobody went on with: 1/);
  const inUse = await find({ opencode: file, opencodeSession: 'ses_main' });
  assert.deepEqual([ids(inUse), inUse.open], [['a_fork'], 1]);
  assert.deepEqual(saidIn(inUse.chats[0]), ['USER Another way.']);
  // 1.x can go back to a part of a message.
  const chat = (revert) => first('one', root, [m1('1', '10-01T10:00', 'user', [text1('Go.')]), m1('2', '10-01T10:01', 'assistant', [text1('Kept.'), text1('Taken back.')]), m1('3', '10-01T10:02', 'user', [text1('Taken back too.')])], { revert });
  for (const [revert, left] of [[{ messageID: 'msg_2', partID: 'prt_2_1' }, ['USER Go.', 'AGENT Kept.']], [{ messageID: 'msg_2' }, ['USER Go.']], [{ messageID: 'msg_x' }, ['USER Go.', 'AGENT Kept.\nTaken back.', 'USER Taken back too.']]]) {
    set({ version: '1.19.6', chats: [chat(revert)] });
    assert.deepEqual(saidIn((await find({ opencode: file })).chats[0]), left);
  }
}));

test('chats of three agents share one order', () => inProject(({ top, root, chat, rollout, run, batch, portion }) => {
  chat('-p', 'claude', root, user('10-01T08:00', 'first.'));
  run('next');
  run('done', portion());
  const { file } = standIn(top, { version: '2.7.0', chats: [second('open', root, [user2('1', '10-03T08:00', 'third.')])] });
  chat('-p', 'later', root, user('10-04T08:00', 'fourth.'));
  rollout('codex', [said('10-02T08:00', 'item-1', 'second.')]);
  assert.match(run('--opencode', file).stdout, /Codex: 1 chat .* OpenCode: 1 chat /);
  run('next', '--opencode', file);
  assert.deepEqual(batch().match(/(first|second|third|fourth)\./g), ['second.', 'third.', 'fourth.']);
  assert.deepEqual(batch().match(/^agent: .*/gm), ['agent: codex', 'agent: opencode', 'agent: claude']);
}));

test('what keeps the chats of OpenCode from being read is said', () => inProject(async ({ top, root, env, run, find }) => {
  // Never used here: its command is not run, since it would make its folders.
  assert.doesNotMatch(run().stdout, /OpenCode: |OpenCode has/);
  const { file, set, calls } = standIn(top, { version: '2.7.0', locked: 3, chats: [second('one', root, [user2('1', '10-01T10:00', 'Hello.')]), second('two', root, [user2('2', '10-01T10:01', 'HIDDEN')])] });
  // A locked database passes, a damaged export does not.
  set({ cut: 'ses_two' });
  let found = await find({ opencode: file });
  assert.deepEqual(ids(found), ['one']);
  assert.match(found.opencode.warnings.join(), /could not be exported: 1 \(two\)\. The first reason: it was cut off\./);
  assert.match(run('next', '--opencode', file).stdout, /could not be exported: 1 \(two\)/);
  // While 2.x moves the chats of 1.x over, its list has only some of them.
  set({ cut: undefined, locked: 0, moving: [{ status: 'required' }, { status: 'running', progress: {} }, { fail: 'HTTP 503 Service Unavailable' }, { status: 'completed' }] });
  assert.deepEqual(ids(await find({ opencode: file })), ['one', 'two']);
  assert.equal(calls().filter((call) => call.includes('migration')).length, 4);
  // Without an answer nobody knows whether the list is whole.
  for (const [answer, reason] of [[{ fail: 'HTTP 503 Service Unavailable' }, /HTTP 503/], [{ fail: 'HTTP 503 Service Unavailable (job 404)' }, /job 404/], [{ state: 'new' }, /a form this script does not know/]]) {
    set({ moving: [{ status: 'running', progress: {} }, answer] });
    const failed = await find({ opencode: file });
    assert.deepEqual(ids(failed), []);
    assert.match(failed.opencode.warnings.join(), reason);
  }
  set({ moving: [{ status: 'error', error: 'x' }] });
  assert.match((await find({ opencode: file })).opencode.warnings.join(), /could not move all the chats of version 1 over/);
  // A new kind of message is counted, and the rest of the chat is read.
  set({ moving: [], chats: [second('new', root, [user2('1', '10-01T10:00', 'Hello.'), m2('2', '10-01T10:01', 'hologram', {}), m2('3', '10-01T10:02', 'assistant', { content: [{ type: 'text', text: 'Seen.' }, { type: 'hologram' }] })]), second('odd', root, [m2('4', '10-01T10:00', 'hologram', {})])] });
  found = await find({ opencode: file });
  assert.deepEqual([saidIn(found.chats[0]), found.chats[0].skipped], [['USER Hello.', 'AGENT Seen.'], 2]);
  assert.ok(found.chats[0].messages[1].id.endsWith('?'));
  assert.match(run('--opencode', file).stdout, /Not understood: 3 lines in 2 chats \(new, odd\)/);
  // A command that does not start is said at once.
  const started = Date.now();
  assert.match(run('--opencode', join(top, 'nothing')).stdout, /could not be run/);
  assert.ok(Date.now() - started < 30000);
  set({ chats: { length: 0 } });
  assert.match((await find({ opencode: file })).opencode.warnings.join(), /the list of its chats could not be read/);
}));

test('the opencode command is found in PATH, in the folders of its installers and in the desktop app', () => {
  const top = realpathSync(mkdtempSync(join(tmpdir(), 'kit-opencode-')));
  try {
    const put = (...paths) => paths.map((path) => {
      const file = join(top, path);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, '');
      chmodSync(file, 0o755);
      return file;
    });
    const own = (platform, env) => commands({ platform, home: join(top, 'home'), env }).filter((file) => file.startsWith(top));
    const [inPath, installed, app] = put('bin/opencode', 'home/.opencode/bin/opencode', 'home/Library/Application Support/ai.opencode.desktop/cli/2.5.1-arm64/opencode-cli');
    assert.deepEqual(own('darwin', { PATH: join(top, 'bin') }), [inPath, installed, app]);
    assert.deepEqual(own('linux', { PATH: 'bin' }), [installed]);
    // npm on Windows writes opencode.cmd, which only a shell runs, and the program is next to it.
    const [, npm, windowsApp] = put('npm/opencode.cmd', 'npm/node_modules/@opencode/cli/bin/opencode.exe', 'roaming/ai.opencode.desktop/cli/2.6.0-x64/opencode-cli.exe');
    assert.deepEqual(own('win32', { Path: join(top, 'npm'), APPDATA: join(top, 'roaming') }), [npm, windowsApp]);
  } finally {
    rmSync(top, { recursive: true, force: true });
  }
});

test('of a chat that was in another project only what was said in this one is read', () => inProject(async ({ top, root, run, find, batch }) => {
  const other = join(top, 'other');
  const moved = (id, moment, from, to) => m2(id, moment, 'location-switched', { location: { directory: to }, ...(from ? { previous: { location: { directory: from } } } : {}) });
  const { file, set } = standIn(top, { version: '2.7.0', chats: [
    second('came', root, [user2('1', '10-01T10:00', 'HIDDEN'), agent2('2', '10-01T10:01', 'HIDDEN'), moved('3', '10-01T10:02', other, join(root, 'src')), user2('4', '10-01T10:03', 'Here.'),
      moved('5', '10-01T10:04', join(root, 'src'), other), m2('6', '10-01T10:05', 'hologram', {}), user2('7', '10-01T10:06', 'HIDDEN'), moved('8', '10-01T10:07', other, root), user2('9', '10-01T10:08', 'Back.')], { title: 'HIDDEN' }),
    // Between folders of the project nothing changes, also when that was taken back.
    second('stayed', root, [user2('10', '10-02T10:00', 'One.'), moved('11', '10-02T10:01', join(root, 'src'), root), user2('12', '10-02T10:02', 'HIDDEN')], { revert: { messageID: 'msg_12' } }),
    second('unsaid', root, [user2('13', '10-03T10:00', 'HIDDEN'), moved('14', '10-03T10:01', undefined, root)]),
  ] });
  let found = await find({ opencode: file });
  assert.deepEqual(found.chats.map((chat) => [chat.title, chat.skipped, ...saidIn(chat)]), [['', 0, 'USER Here.', 'USER Back.'], ['Title stayed', 0, 'USER One.']]);
  assert.match(found.opencode.notes.join(), /in another folder for a time: 2\./);
  assert.doesNotMatch(found.opencode.notes.join(), /without a conversation/);
  run('next', '--opencode', file);
  assert.doesNotMatch(batch(), /HIDDEN/);
  assert.match(batch(), /=== CHAT came: no title/);
  // The title and a fork come from the other project too, also when no word shows it: the chat was moved before anything was said, or the fork goes
  // back to a point before the move, whether its parent is still in this project or not.
  const words = [user2('20', '10-04T10:00', 'HIDDEN'), user2('21', '10-04T10:01', 'HIDDEN')];
  const fork = second('fork', root, [{ ...words[0], id: 'msg_f0' }, user2('22', '10-04T11:00', 'In the fork.')], { title: 'HIDDEN', time: { created: at('10-04T10:59') }, fork: { sessionID: 'ses_parent' } });
  for (const back of [[], [moved('24', '10-04T10:03', root, other)]]) {
    set({ chats: [
      second('empty', root, [moved('19', '10-03T09:00', other, root), user2('18', '10-03T10:00', 'Here.')], { title: 'HIDDEN' }),
      second('parent', back.length ? other : root, [...words, moved('23', '10-04T10:02', other, root), ...back], { title: 'HIDDEN' }), fork,
      second('again', root, [{ ...words[0], id: 'msg_g0' }, user2('25', '10-04T12:00', 'In a fork of it.')], { title: 'HIDDEN', time: { created: at('10-04T11:59') }, fork: { sessionID: 'ses_fork' } }),
    ] });
    found = await find({ opencode: file });
    assert.deepEqual(found.chats.map((chat) => [chat.id, chat.title, ...saidIn(chat)]), [['empty', '', 'USER Here.'], ['fork', '', 'USER In the fork.'], ['again', '', 'USER In a fork of it.']]);
    assert.deepEqual(found.opencode.warnings, []);
  }
  // Of a parent that was deleted nobody knows where it was: the words are taken, the title is not.
  set({ chats: [second('orphan', root, [user2('26', '10-04T10:00', 'Kept.')], { title: 'HIDDEN', fork: { sessionID: 'ses_deleted' } }), second('first', root, [user2('27', '10-05T10:00', 'Mine.')]), second('child', root, [user2('28', '10-06T10:00', 'Mine too.')], { fork: { sessionID: 'ses_first' } })] });
  assert.deepEqual((await find({ opencode: file })).chats.map((chat) => [chat.title, ...saidIn(chat)]), [['', 'USER Kept.'], ['Title first', 'USER Mine.'], ['Title child', 'USER Mine too.']]);
  // 1.x names the folder with each answer.
  const answer1 = (id, moment, text, parent, cwd) => m1(id, moment, 'assistant', [text1(text)], { parentID: `msg_${parent}`, path: { cwd, root: cwd } });
  set({ version: '1.19.6', chats: [first('came', root, [m1('1', '10-01T10:00', 'user', [text1('HIDDEN')]), answer1('2', '10-01T10:01', 'HIDDEN', '1', other), m1('3', '10-01T10:02', 'user', [text1('Here.')]), answer1('4', '10-01T10:03', 'Yes.', '3', root), m1('5', '10-01T10:04', 'user', [text1('And?')])])] });
  found = await find({ opencode: file });
  assert.deepEqual(found.chats.map((chat) => [chat.title, ...saidIn(chat)]), [['', 'USER Here.', 'AGENT Yes.', 'USER And?']]);
}));

test('a comment next to other words comes once over the move to 2.x, and nothing of the program is taken for the words of the person', () => inProject(async ({ top, root, run, find, portion }) => {
  const comment1 = (path, comment, lines) => text1(`The user made the following comment regarding ${lines ? `lines ${lines[0]} through ${lines[1]}` : 'this file'} of ${path}: ${comment}`, { synthetic: true, metadata: { opencodeComment: { path, comment, ...(lines ? { selection: { startLine: lines[1], endLine: lines[0] } } : {}) } } });
  const read = 'Called the Read tool with the following input: {}\n\n1: HIDDEN';
  const { file, set } = standIn(top, { version: '1.19.6', chats: [first('one', root, [
    m1('1', '10-01T10:00', 'user', [text1('Look at @b.ts'), { type: 'file', mime: 'text/plain', filename: 'b.ts', source: { text: { value: '@b.ts' } } }, comment1('src/a.ts', 'Rename it.', [3, 5]), { type: 'file', mime: 'text/plain', filename: 'a.ts' }, text1(read, { synthetic: true }), comment1('c.ts', 'Drop it.')]),
  ])] });
  const words = ['USER [a file, not shown here]\nLook at @b.ts', 'USER [comment on src/a.ts, lines 3-5] Rename it.\n[comment on c.ts] Drop it.'];
  const before = await find({ opencode: file });
  assert.deepEqual(saidIn(before.chats[0]), words);
  run('next', '--opencode', file);
  assert.match(run('done', portion()).stdout, /, 2 messages\./);
  const note = 'The user made the following comment regarding ';
  const taken = (text) => [second('one', root, [
    user2('1', '10-01T10:00', 'Look at @b.ts\n\n[Attachment unavailable after migration: b.ts (text/plain)]\n\n[Attachment unavailable after migration: a.ts (text/plain)]'), m2('new', '10-01T10:00', 'synthetic', { text }),
  ])];
  set({ version: '2.7.0', chats: taken(`${note}lines 3 through 5 of src/a.ts: Rename it.\n\n${read}\n\n${note}this file of c.ts: Drop it.`) });
  const after = await find({ opencode: file });
  assert.deepEqual(saidIn(after.chats[0]), words);
  assert.deepEqual(after.chats[0].messages.map(({ id }) => id), before.chats[0].messages.map(({ id }) => id));
  assert.match(run('next', '--opencode', file).stdout, /Nothing left to record\./);
  // Where a comment ends is not known when something else than the usual follows.
  set({ chats: taken(`${note}this file of c.ts: Drop it.\n\nHIDDEN`) });
  assert.deepEqual(saidIn((await find({ opencode: file })).chats[0])[1], 'USER [comment on c.ts] Drop it. … cut');
}));

test('an answer that goes on comes again when it is whole, and a chat at work is left for later', () => inProject(async ({ top, root, run, find, batch, portion }) => {
  const running = { type: 'tool', tool: 'bash', state: { status: 'running', input: {}, time: { start: at('10-01T10:01') } } };
  const half = (parts, more) => [first('one', root, [m1('1', '10-01T10:00', 'user', [text1('Go.')]), m1('2', '10-01T10:01', 'assistant', parts, more)])];
  const { file, set } = standIn(top, { version: '1.19.6', chats: half([text1('First half.'), running], { time: { created: at('10-01T10:01') } }) });
  run('next', '--opencode', file);
  assert.match(batch(), /First half\./);
  assert.doesNotMatch(run('--opencode', file).stdout, /Not understood/);
  run('done', portion());
  // Unchanged, as after a crash, it has nothing new.
  assert.match(run('next', '--opencode', file).stdout, /Nothing left/);
  set({ chats: half([text1('First half.'), { ...running, state: { ...running.state, status: 'completed' } }, text1('Second half.')]) });
  run('next', '--opencode', file);
  assert.match(batch(), /First half\.\n  Second half\./);
  run('done', portion());
  assert.match(run('next', '--opencode', file).stdout, /Nothing left/);
  // The same when a part of it is taken back and restored, and taking it back once more says nothing new.
  const parts = [m1('1', '10-01T10:00', 'user', [text1('Go.')]), m1('2', '10-01T10:01', 'assistant', [text1('Kept.'), text1('Restored.')])];
  const undone = (revert) => set({ chats: [first('undone', root, parts, { revert })] });
  undone({ messageID: 'msg_2', partID: 'prt_2_1' });
  run('next', '--opencode', file);
  assert.match(batch(), /AGENT .*\n  Kept\.\n$/);
  run('done', portion());
  undone(undefined);
  run('next', '--opencode', file);
  assert.match(batch(), /AGENT .*\n  Kept\.\n  Restored\.\n$/);
  run('done', portion());
  undone({ messageID: 'msg_2', partID: 'prt_2_1' });
  assert.match(run('next', '--opencode', file).stdout, /Nothing left/);
  // Nor when the part itself was never recorded, only the whole.
  rmSync(join(root, WORK), { recursive: true });
  undone(undefined);
  run('next', '--opencode', file);
  run('done', portion());
  undone({ messageID: 'msg_2', partID: 'prt_2_1' });
  assert.match(run('next', '--opencode', file).stdout, /Nothing left/);
  // The last words are old, but a tool, an answer or a turn has just ended.
  const old = user2('1', '12-27T11:00', 'Go.');
  for (const last of [agent2('2', '12-27T11:01', 'Working.', tool2('shell', { status: 'completed' }, '12-27T11:58')), { ...agent2('2', '12-27T11:01', 'Working.'), time: { created: at('12-27T11:01'), completed: at('12-27T11:58') } }, m2('2', '12-27T11:58', 'idle', {})]) {
    set({ version: '2.7.0', chats: [second('two', root, [old, last])] });
    const found = await find({ opencode: file });
    assert.deepEqual([ids(found), found.open], [[], 1]);
  }
}));

test('a fork does not bring back what was recorded from a parent that is gone or cannot be read', () => inProject(({ top, root, run, batch, portion }) => {
  const words = (n) => [user2(`${n}1`, '10-01T10:00', 'Yes.'), agent2(`${n}2`, '10-01T10:01', 'Which?', tool2('question', { status: 'completed', input: { questions: [{ question: 'Which?' }] }, metadata: { answers: [['A']] } }))];
  const parent = second('main', root, words('a'));
  const fork = second('fork', root, [...words('b'), user2('b3', '10-01T11:00', 'Another way.')], { time: { created: at('10-01T10:59') }, fork: { sessionID: 'ses_main', boundary: { type: 'through', messageID: 'msg_a2' } } });
  const { file, set } = standIn(top, { version: '2.7.0', chats: [parent] });
  const next = () => run('next', '--opencode', file).stdout;
  next();
  assert.match(run('done', portion()).stdout, /, 3 messages\./);
  // While its parent cannot be read a fork waits, and nothing of the parent comes a second time.
  for (const state of [{ cut: 'ses_main' }, { cut: undefined, broken: 'ses_main' }]) {
    set({ chats: [parent, fork], ...state });
    assert.match(next(), /^Nothing left to record from the messages read\.\n.*could not be exported: 1 \(main\).*\n.*forks left for later: 1 \(fork\)/);
  }
  // Of a deleted one the copies stand before what is new, to make sense of it, and are not handed over again.
  set({ chats: [fork], broken: undefined });
  next();
  assert.deepEqual(batch().match(/^(USER|AGENT) .*\n  .*/gm).map((line) => line.split('\n')[1]), ['  Another way.']);
  run('done', portion());
  // The other way round: what was recorded from the fork does not come again with its parent.
  rmSync(join(root, WORK), { recursive: true });
  set({ chats: [fork], cut: undefined });
  next();
  run('done', portion());
  set({ chats: [parent, fork] });
  assert.match(next(), /Nothing left to record\./);
}));

test('chats are handed over only for the agents the person agreed to, also when they turn up after the overview', () => inProject(({ top, root, chat, rollout, run, ask, batch, portion }) => {
  const work = join(root, WORK);
  chat('-p', 'claude', root, user('10-01T08:00', 'first.'));
  assert.match(ask().stdout, /The person was not asked about all of them yet\. Once they agree: next --agents claude,/);
  // Nothing is written, neither text nor a mark that would pass for a yes.
  const refused = ask('next');
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /nothing was handed over: .* chats of Claude Code\. Once they agree: next --agents claude,/);
  assert.equal(existsSync(work), false);
  ask('next', '--agents', 'claude');
  run('done', portion());
  // A chat in use at the time of the overview is counted there without its agent, and can be over by the time of the next command.
  const { file, set } = standIn(top, { version: '2.7.0', chats: [second('open', root, [m2('1', '10-02T08:00', 'user', { text: 'second.' })])] });
  const now = (ago) => set({ chats: [second('open', root, [{ ...user2('1', '10-02T08:00', 'second.'), time: { created: Date.now() - ago } }])] });
  now(9 * 60 * 1000);
  const overview = ask('--opencode', file).stdout;
  assert.match(overview, /OpenCode: 0 chats /);
  assert.doesNotMatch(overview, /was not asked/);
  now(11 * 60 * 1000);
  assert.match(ask('next', '--opencode', file).stderr, /chats of OpenCode\. Once they agree: next --agents claude,opencode,/);
  assert.deepEqual(readdirSync(work).filter((name) => /\.md$|waiting|opencode/.test(name)), []);
  assert.match(ask('--opencode', file).stdout, /First run with OpenCode: /);
  // What the script suggests keeps to the agents of the run: one that was left out does not come back with it.
  assert.match(ask('--opencode', file, '--agents', 'opencode').stdout, /Claude Code: left out\..*\n.*\n.* next --agents opencode,/);
  // The same for Codex. An agent left out of the list is not read at all, and the ones agreed to are remembered.
  rollout('codex', [said('10-03T08:00', 'item-1', 'third.')]);
  assert.match(ask('next', '--opencode', file).stderr, /chats of Codex and OpenCode\./);
  set({});
  ask('next', '--opencode', file, '--agents', 'claude, codex');
  assert.deepEqual(batch().match(/(first|second|third)\./g), ['third.']);
  assert.equal(existsSync(join(top, 'opencode-cli/calls')), false);
  assert.match(ask('--opencode', file, '--agents', 'claude,codex').stdout, /Codex: 1 chat .* OpenCode: left out\./);
  run('done', portion());
  assert.equal(ask('next', '--agents', 'claude,codex').stdout.trim(), 'Nothing left to record.');
  assert.equal(ask('next').stdout.trim(), 'Nothing left to record.');
  for (const list of ['cursor', ',', 'toString']) assert.match(ask('next', '--agents', list).stderr, /--agents needs a list of claude, codex, opencode/);
}));

test('two messages of one chat that say the same at the same moment are two, also when a portion ends between them', () => inProject(({ top, root, run, batch, portion }) => {
  const twice = `Again. ${'a'.repeat(900)}`;
  const words = (n) => [user2(`${n}1`, '10-01T10:00', twice), user2(`${n}2`, '10-01T10:00', twice)];
  const { file, set } = standIn(top, { version: '2.7.0', chats: [second('one', root, words('a'))] });
  for (let count = 0; count < 2; count += 1) {
    run('next', '--opencode', file, '--budget', '1000');
    assert.equal(batch().match(/Again\./g).length, 1);
    run('done', portion());
  }
  // Both are known in a fork.
  set({ chats: [second('fork', root, words('b'))] });
  assert.match(run('next', '--opencode', file).stdout, /Nothing left/);
}));

test('a fork hands over what it copied only as far as its parent shows that it was said here', () => inProject(async ({ top, root, find }) => {
  const other = join(top, 'other');
  const moved = (id, moment, from, to) => m2(id, moment, 'location-switched', { location: { directory: to }, previous: { location: { directory: from } } });
  // Said elsewhere, then moved here, then said here; the fork goes back to the point before the move.
  const old = (n) => [user2(`${n}1`, '10-01T10:00', 'HIDDEN one.'), user2(`${n}2`, '10-01T10:01', 'HIDDEN two.')];
  const parent = (messages, more) => second('parent', root, messages, { title: 'HIDDEN', ...more });
  const whole = [...old('a'), moved('a3', '10-01T10:02', other, root), user2('a4', '10-01T10:03', 'Here.')];
  const child = (name, from, n, more) => second(name, root, [...old(n), user2(`${n}9`, '10-02T10:00', `Own of ${name}.`)], { title: 'HIDDEN', time: { created: at('10-01T12:00') }, fork: { sessionID: `ses_${from}` }, ...more });
  const chats = (first) => [first, child('fork', 'parent', 'b'), child('grandchild', 'fork', 'c', { time: { created: at('10-01T13:00') } })];
  const { file, set } = standIn(top, { version: '2.7.0', chats: chats(parent(whole)) });
  const told = async () => {
    const found = await find({ opencode: file });
    assert.ok(found.chats.every((chat) => chat.title === '' && !saidIn(chat).join().includes('HIDDEN')));
    return [found.chats.flatMap(saidIn), found.opencode.warnings.join('\n')];
  };
  const own = ['USER Own of fork.', 'USER Own of grandchild.'];
  assert.deepEqual(await told(), [['USER Here.', ...own], '']);
  // The parent has all of it taken back, and may later have lost the older words.
  set({ chats: chats(parent(whole, { revert: { messageID: 'msg_a1' } })) });
  assert.deepEqual(await told(), [own, '']);
  set({ chats: chats(parent(whole.slice(1))) });
  assert.deepEqual(await told(), [['USER Here.', ...own], '']);
  // What was said here stays in a fork made after the move, though the parent has taken it back since.
  const after = second('after', root, [...old('f'), moved('f3', '10-01T10:02', other, root), user2('f4', '10-01T10:03', 'Here.')], { title: 'HIDDEN', time: { created: at('10-01T12:00') }, fork: { sessionID: 'ses_parent' } });
  set({ chats: [parent(whole, { revert: { messageID: 'msg_a4' } }), after] });
  assert.deepEqual(await told(), [['USER Here.'], '']);
  // It cannot be read, here or in the other project: every fork down the line waits, and the reason is said.
  for (const directory of [root, other]) {
    for (const [state, reason] of [[{ broken: 'ses_parent', cut: undefined }, /HTTP 503/], [{ broken: undefined, cut: 'ses_parent' }, /it was cut off/]]) {
      set({ chats: chats(parent(whole, { location: { directory } })), ...state });
      const [said, warnings] = await told();
      assert.deepEqual(said, []);
      assert.match(warnings, /forks left for later: 2 \(fork, grandchi\)\./);
      assert.match(warnings, reason);
    }
  }
  // A parent that was always here vouches for all of it, also for what it no longer has.
  set({ cut: undefined, chats: [second('home', root, [user2('d1', '10-01T10:00', 'First.')]), second('branch', root, [user2('e1', '10-01T10:00', 'First.'), user2('e2', '10-01T10:01', 'Undone there.'), user2('e3', '10-02T10:00', 'Own.')], { time: { created: at('10-01T12:00') }, fork: { sessionID: 'ses_home' } })] });
  const found = await find({ opencode: file });
  assert.deepEqual(found.chats.map((chat) => [chat.title, ...saidIn(chat)]), [['Title home', 'USER First.'], ['Title branch', 'USER Undone there.', 'USER Own.']]);
}));
