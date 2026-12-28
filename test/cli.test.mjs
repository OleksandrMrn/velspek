// Tests of the velspek CLI: node --test test/cli.test.mjs

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs, { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { askMemory, askTools, dependencyWarning, detectTools, install, parseMemory, parseTools, uninstall } from '../bin/velspek.mjs';
import { check } from '../template/docs/specs/_tools/check.mjs';

const KIT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CLI = join(KIT, 'bin/velspek.mjs');
const KIT_SETTINGS = JSON.parse(readFileSync(join(KIT, 'template/claude/settings.json'), 'utf8')).permissions;

// Runs `body` in an empty directory with helpers to read and write its files.
function inProject(body) {
  const root = mkdtempSync(join(tmpdir(), 'velspek-'));
  const read = (path) => readFileSync(join(root, path), 'utf8');
  const write = (path, text) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  try {
    body({ root, read, write, has: (path) => existsSync(join(root, path)) });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

// Every file under `root`, by its path with forward slashes.
function walk(root, prefix = '') {
  return readdirSync(join(root, prefix), { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? walk(root, `${prefix}${entry.name}/`) : [`${prefix}${entry.name}`]));
}

const snapshot = (root) => Object.fromEntries(walk(root).sort().map((path) => [path, readFileSync(join(root, path), 'utf8')]));
const crlf = (text) => text.replace(/\r?\n/g, '\r\n');
const run = (...args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });

const reports = (report, fragment) => assert.ok(report.some((line) => line.includes(fragment)), `no line with '${fragment}' in ${JSON.stringify(report)}`);
const count = (text, part) => text.split(part).length - 1;
const sha = (text) => createHash('sha256').update(text).digest('hex');

// `text` with each `from` replaced by its `to`; a `from` that is absent fails the test.
function edit(text, ...pairs) {
  for (const [from, to] of pairs) {
    assert.ok(text.includes(from), `the text has no '${from}'`);
    text = text.replace(from, to);
  }
  return text;
}

test('init installs the rules, both sets of skills, the docs and a manifest', () => {
  inProject(({ root, read, has }) => {
    install(root);
    assert.equal(count(read('AGENTS.md'), '<!-- velspek:start'), 1);
    assert.match(read('AGENTS.md'), /<!-- velspek:end -->\n\n## 9\. Project-specific/);
    const claude = read('.claude/skills/vel-spec/SKILL.md');
    const codex = read('.agents/skills/vel-spec/SKILL.md');
    assert.match(claude, /^disable-model-invocation: true$/m);
    assert.equal(codex, claude);
    assert.equal(read('.agents/skills/vel-spec/agents/openai.yaml'), 'policy:\n  allow_implicit_invocation: false\n');
    for (const path of ['docs/specs/README.md', 'docs/specs/_template/spec.md', 'docs/specs/_tools/check.mjs', 'docs/specs/_tools/README.md', 'docs/adr/_template.md', 'docs/investigations/_template/roadmap.md', 'docs/memory/README.md', 'docs/memory/_template/session.md', 'docs/memory/_tools/recall.mjs', 'docs/memory/_tools/chats.mjs', 'docs/memory/_tools/claude.mjs', 'docs/memory/_tools/codex.mjs', 'docs/memory/_tools/chat-text.mjs', 'docs/specs/_tools/documents.mjs', '.gitignore', '.claude/settings.json']) {
      assert.ok(has(path), path);
    }
    assert.ok(!has('docs/specs/_tools/check.test.mjs'));
    assert.deepEqual(JSON.parse(read('.velspek.json')).tools, ['claude', 'codex']);
    assert.deepEqual(check(root), []);
  });
});

test('a second run changes nothing, and a dry run writes nothing', () => {
  inProject(({ root }) => {
    reports(install(root, { dryRun: true }), 'AGENTS.md');
    assert.deepEqual(readdirSync(root), []);
    install(root);
    assert.deepEqual(install(root), []);
  });
});

test('an existing AGENTS.md keeps its text and gets the block and section 9 once', () => {
  inProject(({ root, read, write }) => {
    write('AGENTS.md', '# Our rules\n\nUse tabs.\n');
    reports(install(root), 'the block and section 9 were appended');
    const agents = read('AGENTS.md');
    assert.ok(agents.startsWith('# Our rules\n\nUse tabs.\n\n<!-- velspek:start'));
    assert.match(agents, /## 9\. Project-specific/);
    install(root);
    assert.equal(count(read('AGENTS.md'), '<!-- velspek:start'), 1);
  });
});

test('update replaces the block and leaves section 9 alone', () => {
  inProject(({ root, read, write }) => {
    install(root);
    write('AGENTS.md', edit(read('AGENTS.md'), ['- Chat language (section 7):', '- Chat language (section 7): Ukrainian'], ["## 1. Core rule: ask, don't assume", '## 1. An older rule']));
    reports(install(root), 'updated  AGENTS.md');
    assert.match(read('AGENTS.md'), /## 1\. Core rule: ask, don't assume/);
    assert.match(read('AGENTS.md'), /- Chat language \(section 7\): Ukrainian/);
  });
});

test('a kit file changed locally is kept unless forced', () => {
  inProject(({ root, read, write }) => {
    install(root);
    write('docs/specs/README.md', 'our own process\n');
    reports(install(root), 'kept     docs/specs/README.md');
    assert.equal(read('docs/specs/README.md'), 'our own process\n');
    reports(install(root, { force: true }), 'updated  docs/specs/README.md');
    assert.notEqual(read('docs/specs/README.md'), 'our own process\n');
    assert.deepEqual(install(root), []);
  });
});

test('a file the kit no longer ships is removed, unless it was changed', () => {
  inProject(({ root, read, write, has }) => {
    install(root);
    const manifest = JSON.parse(read('.velspek.json'));
    write('docs/specs/_template/plan.md', 'old\n');
    write('docs/old/guide.md', 'edited\n');
    manifest.files['docs/specs/_template/plan.md'] = sha('old\n');
    manifest.files['docs/old/guide.md'] = sha('as installed\n');
    write('.velspek.json', JSON.stringify(manifest));
    const report = install(root);
    reports(report, 'removed  docs/specs/_template/plan.md');
    reports(report, 'kept     docs/old/guide.md (no longer in the kit');
    assert.ok(!has('docs/specs/_template/plan.md') && has('docs/specs/_template/spec.md'));
    assert.equal(read('docs/old/guide.md'), 'edited\n');
    assert.ok(!('docs/old/guide.md' in JSON.parse(read('.velspek.json')).files));
  });
});

test('permission rules are merged into existing settings and taken out again', () => {
  inProject(({ root, read, write }) => {
    write('.claude/settings.json', JSON.stringify({ model: 'x', permissions: { allow: ['Bash(npm test)', KIT_SETTINGS.allow[0]] } }));
    install(root);
    const merged = JSON.parse(read('.claude/settings.json'));
    assert.equal(merged.model, 'x');
    assert.equal(merged.permissions.allow[0], 'Bash(npm test)');
    assert.equal(count(JSON.stringify(merged.permissions.allow), JSON.stringify(KIT_SETTINGS.allow[0])), 1);
    assert.deepEqual(merged.permissions.deny, KIT_SETTINGS.deny);
    uninstall(root);
    assert.deepEqual(JSON.parse(read('.claude/settings.json')), { model: 'x', permissions: { allow: ['Bash(npm test)', KIT_SETTINGS.allow[0]], deny: [] } });
  });
});

test('settings that are not JSON stop the run before anything is written', () => {
  inProject(({ root, write }) => {
    write('.claude/settings.json', '{ // comment\n}');
    assert.throws(() => install(root), /not valid JSON/);
    assert.deepEqual(readdirSync(root), ['.claude']);
  });
});

test('one agent installs no files of the others, and a later update keeps that choice', () => {
  inProject(({ root, has }) => {
    install(root, { tools: ['codex'] });
    assert.ok(has('.agents/skills/vel-implement/SKILL.md'));
    assert.ok(!has('.claude'));
    assert.deepEqual(install(root), []);
    reports(install(root, { tools: ['claude'] }), 'removed  .agents/skills/vel-implement/SKILL.md');
    assert.ok(!has('.agents'));
    assert.ok(has('.claude/settings.json'));
  });
});

test('.gitignore gets the missing lines only, above the lines of the project', () => {
  inProject(({ root, read, write }) => {
    write('.gitignore', 'node_modules/\n.env\n');
    install(root);
    assert.equal(read('.gitignore'), '.DS_Store\n.env.*\n!.env.example\n.claude/settings.local.json\nCLAUDE.local.md\nnode_modules/\n.env\n');
    assert.deepEqual(install(root), []);
  });
});

test('the ignore rules of the project keep the last word', () => {
  for (const own of ['.env*\n!.env.sample\n!.env.example\n', '.env\n!.env.example\n']) {
    inProject(({ root, read, write }) => {
      execFileSync('git', ['init', '-q', root]);
      write('.gitignore', own);
      install(root);
      const ignored = (path) => spawnSync('git', ['-C', root, 'check-ignore', '-q', path]).status === 0;
      assert.ok(ignored('.env') && ignored('.env.local') && ignored('CLAUDE.local.md'), own);
      assert.ok(!ignored('.env.example'), own);
      assert.equal(ignored('.env.sample'), !own.includes('.env.sample'), own);
      assert.ok(read('.gitignore').endsWith(own));
    });
  }
});

test('uninstall removes the kit and keeps what the project wrote', () => {
  inProject(({ root, read, write, has }) => {
    install(root);
    write('AGENTS.md', read('AGENTS.md').replace('- Stack and versions:', '- Stack and versions: Go 1.23'));
    write('docs/specs/ABC-1-first.md', 'ours\n');
    write('docs/investigations/README.md', 'changed\n');
    reports(uninstall(root), 'kept     docs/investigations/README.md');
    assert.equal(read('docs/specs/ABC-1-first.md'), 'ours\n');
    assert.ok(!has('docs/specs/README.md') && !has('docs/adr') && !has('.claude') && !has('.agents') && !has('.velspek.json'));
    assert.ok(has('docs/investigations/README.md') && has('.gitignore'));
    assert.ok(!read('AGENTS.md').includes('<!-- velspek'));
    assert.match(read('AGENTS.md'), /^# AGENTS\.md — Rules for AI agents\n\n## 9\. Project-specific\n/);
    assert.match(read('AGENTS.md'), /- Stack and versions: Go 1\.23/);
  });
});

test('uninstall of an untouched install leaves only .gitignore', () => {
  inProject(({ root }) => {
    install(root);
    uninstall(root);
    assert.deepEqual(readdirSync(root), ['.gitignore']);
    assert.throws(() => uninstall(root), /not installed/);
  });
});

test('the command line installs, checks and reports errors', () => {
  inProject(({ root }) => {
    const failed = spawnSync(process.execPath, [CLI, 'update', root], { encoding: 'utf8' });
    assert.equal(failed.status, 1);
    assert.match(failed.stderr, /run "npx velspek init" first/);
    assert.match(execFileSync(process.execPath, [CLI, 'init', root, '--tools', 'claude,codex'], { encoding: 'utf8' }), /installed\n\nNext:/);
    assert.match(execFileSync(process.execPath, [CLI, 'update', root], { encoding: 'utf8' }), /already up to date/);
    assert.equal(execFileSync(process.execPath, [join(root, 'docs/specs/_tools/check.mjs')], { encoding: 'utf8' }), 'ok\n');
    for (const list of [['emacs'], ['claude,emacs'], ['']]) assert.match(run('init', root, '--tools', ...list).stderr, /choose from claude, codex, cursor, opencode, copilot, or all/);
    assert.match(run('init', root, '--tools').stderr, /no agent named/);
    assert.equal(spawnSync(process.execPath, [CLI, 'sync'], { encoding: 'utf8' }).status, 1);
  });
});

test('a checkout with CRLF line endings is the same kit', () => {
  inProject(({ root, read, write }) => {
    install(root);
    write('AGENTS.md', edit(read('AGENTS.md'), ['<!-- velspek:start', 'Our own rule.\n\n<!-- velspek:start']));
    for (const path of walk(root)) write(path, crlf(read(path)));
    assert.deepEqual(check(root), []);
    assert.deepEqual(install(root), []);
    write('AGENTS.md', edit(read('AGENTS.md'), ["## 1. Core rule: ask, don't assume", '## 1. An older rule']));
    write('.gitignore', edit(read('.gitignore'), ['.DS_Store\r\n', '']));
    assert.deepEqual(install(root), ['updated  AGENTS.md', 'updated  .gitignore']);
    assert.match(read('AGENTS.md'), /## 1\. Core rule: ask, don't assume\r\n/);
    assert.ok(read('.gitignore').startsWith('.DS_Store\r\n.env\r\n'));
    for (const path of ['AGENTS.md', '.gitignore']) assert.doesNotMatch(read(path), /[^\r]\n/, path);
    write('docs/specs/README.md', `${read('docs/specs/README.md')}ours\r\n`);
    const report = uninstall(root);
    assert.deepEqual(report.filter((line) => line.startsWith('kept')), ['kept     docs/specs/README.md (changed locally; --force removes it)']);
    assert.deepEqual(walk(root).sort(), ['.gitignore', 'AGENTS.md', 'docs/specs/README.md']);
    assert.ok(read('AGENTS.md').startsWith('# AGENTS.md — Rules for AI agents\r\n\r\nOur own rule.\r\n\r\n## 9. Project-specific\r\n'));
    assert.doesNotMatch(read('AGENTS.md'), /[^\r]\n/);
  });
});

test('damaged markers in AGENTS.md stop the run before anything is written', () => {
  const start = /<!-- velspek:start[^>]*-->/;
  const damages = {
    'no end': (agents) => agents.replace('<!-- velspek:end -->', ''),
    'a second end': (agents) => `${agents}\nOur own rule.\n\n<!-- velspek:end -->\n`,
    'a second start': (agents) => `${agents}\n${start.exec(agents)[0]}\n`,
    'the end before the start': (agents) => agents.replace('<!-- velspek:end -->', '').replace(start, (marker) => `<!-- velspek:end -->\n\n${marker}`),
  };
  for (const [name, damage] of Object.entries(damages)) {
    inProject(({ root, read, write }) => {
      install(root);
      write('AGENTS.md', damage(read('AGENTS.md')));
      write('docs/specs/README.md', 'a change the run would report\n');
      const before = snapshot(root);
      assert.throws(() => install(root, { force: true }), /velspek markers/, name);
      assert.throws(() => uninstall(root, { force: true }), /velspek markers/, name);
      assert.deepEqual(snapshot(root), before, name);
    });
  }
});

test('a reinstall puts the block back before the section 9 the project filled', () => {
  inProject(({ root, read, write }) => {
    install(root);
    write('AGENTS.md', edit(read('AGENTS.md'), ['- Stack and versions:', '- Stack and versions: Go 1.23']));
    const filled = read('AGENTS.md');
    uninstall(root);
    reports(install(root), 'the block was put before the section 9');
    assert.equal(read('AGENTS.md'), filled);
    assert.deepEqual(install(root), []);
  });
  inProject(({ root, read, write }) => {
    write('AGENTS.md', '# Ours\n\n## 9. Deployment\n\nBy hand.\n');
    install(root);
    assert.ok(read('AGENTS.md').startsWith('# Ours\n\n## 9. Deployment\n\nBy hand.\n\n<!-- velspek:start'));
    assert.equal(count(read('AGENTS.md'), '## 9. Project-specific'), 1);
  });
  inProject(({ root, write }) => {
    write('AGENTS.md', '# Ours\n\n## 9. Project-specific\n\n- a\n\n## 9. Project-specific\n\n- b\n');
    assert.throws(() => install(root), /two sections '## 9\. Project-specific'/);
    assert.deepEqual(readdirSync(root), ['AGENTS.md']);
  });
});

test('a damaged manifest stops the run before anything is touched', () => {
  const damages = {
    'not JSON': () => '{',
    'no files': (manifest) => JSON.stringify({ ...manifest, files: [] }),
    'an unknown tool': (manifest) => JSON.stringify({ ...manifest, tools: ['emacs'] }),
    'a checksum that is no text': (manifest) => JSON.stringify({ ...manifest, files: { 'docs/specs/README.md': 1 } }),
    'rules that are no list': (manifest) => JSON.stringify({ ...manifest, settings: { allow: 'all', deny: [] } }),
    'no version': (manifest) => JSON.stringify({ ...manifest, version: 'latest' }),
    'an unknown memory mode': (manifest) => JSON.stringify({ ...manifest, memory: 'public' }),
    'pending that is no rules': (manifest) => JSON.stringify({ ...manifest, pending: true }),
    'a path above the project': (manifest) => JSON.stringify({ ...manifest, files: { ...manifest.files, '../outside.txt': sha('mine\n') } }),
    'a path through the project and out': (manifest) => JSON.stringify({ ...manifest, files: { 'docs/../../outside.txt': sha('mine\n') } }),
  };
  for (const [name, damage] of Object.entries(damages)) {
    inProject(({ root: parent, read, write }) => {
      const root = join(parent, 'project');
      mkdirSync(root);
      install(root);
      write('outside.txt', 'mine\n');
      write('project/.velspek.json', damage(JSON.parse(read('project/.velspek.json'))));
      const before = snapshot(parent);
      assert.throws(() => install(root, { force: true }), /\.velspek\.json/, name);
      assert.throws(() => uninstall(root, { force: true }), /\.velspek\.json/, name);
      const failed = run('uninstall', root, '--force');
      assert.equal(failed.status, 1, name);
      assert.match(failed.stderr, /^velspek: \.velspek\.json/, name);
      assert.deepEqual(snapshot(parent), before, name);
    });
  }
});

test('a file where the kit needs a folder stops the run before anything is written', () => {
  inProject(({ root, write }) => {
    write('.agents', 'ours\n');
    assert.throws(() => install(root, { dryRun: true }), /\.agents is a file/);
    assert.throws(() => install(root), /\.agents is a file/);
    assert.deepEqual(readdirSync(root), ['.agents']);
  });
});

test('a run that failed halfway is completed by the next one', { skip: process.platform === 'win32' || process.getuid() === 0 }, () => {
  inProject(({ root, read, write, has }) => {
    mkdirSync(join(root, '.agents'));
    chmodSync(join(root, '.agents'), 0o555);
    assert.throws(() => install(root), /EACCES/);
    assert.ok(has('docs/specs/README.md') && !has('.velspek.json'));
    chmodSync(join(root, '.agents'), 0o755);
    install(root);
    assert.deepEqual(install(root), []);
    assert.deepEqual(check(root), []);

    const manifest = JSON.parse(read('.velspek.json'));
    manifest.files['docs/specs/README.md'] = sha('as installed before\n');
    manifest.files['docs/adr/_template.md'] = sha('as installed before\n');
    write('docs/adr/_template.md', 'as installed before\n');
    write('.velspek.json', JSON.stringify(manifest));
    assert.deepEqual(install(root), ['updated  docs/adr/_template.md', 'updated  .velspek.json']);
    assert.deepEqual(install(root), []);

    rmSync(join(root, 'docs/specs'), { recursive: true });
    rmSync(join(root, '.claude/skills'), { recursive: true });
    uninstall(root);
    assert.deepEqual(readdirSync(root), ['.gitignore']);
  });
});

test('uninstall takes no --tools, and dropping an agent is an update', () => {
  inProject(({ root, read, write, has }) => {
    install(root);
    const settings = JSON.parse(read('.claude/settings.json'));
    settings.permissions.allow.push('Bash(npm test)');
    write('.claude/settings.json', JSON.stringify(settings));
    const before = snapshot(root);
    for (const option of ['--tools', '--only']) {
      const failed = run('uninstall', root, option, 'claude');
      assert.equal(failed.status, 1);
      assert.match(failed.stderr, /update --tools/);
    }
    assert.deepEqual(snapshot(root), before);
    install(root, { tools: ['codex'] });
    assert.ok(!has('.claude/skills') && has('.agents/skills/vel-spec/SKILL.md'));
    assert.deepEqual(JSON.parse(read('.claude/settings.json')).permissions, { allow: ['Bash(npm test)'], deny: [] });
    assert.deepEqual(JSON.parse(read('.velspek.json')).settings, { allow: [], deny: [] });
  });
});

test('an install without Claude Code leaves its settings unread', () => {
  inProject(({ root, read, write }) => {
    write('.claude/settings.json', '{ // comment\n}');
    const done = run('init', root, '--tools', 'codex,opencode');
    assert.equal(done.status, 0, done.stderr);
    assert.doesNotMatch(done.stdout, /\.claude/);
    assert.match(done.stdout, /3\. Write the first spec: \$vel-spec <TICKET> in Codex; @vel-spec <TICKET> in OpenCode\.\n/);
    assert.equal(read('.claude/settings.json'), '{ // comment\n}');
  });
  inProject(({ root }) => assert.match(run('init', root, '--tools', 'claude').stdout, /2\. For each protected branch other than main, mirror the deny rules in \.claude\/settings\.json/));
});

test('a first init with no terminal to ask in needs --tools and writes nothing without it', () => {
  inProject(({ root, write }) => {
    const failed = run('init', root);
    assert.equal(failed.status, 1);
    assert.match(failed.stderr, /no terminal to ask in; nothing was installed/);
    assert.match(failed.stderr, /5\. \[ \] GitHub Copilot in VS Code +\.github\/skills/);
    assert.match(failed.stderr, /npx velspek init --tools claude,codex\n/);
    assert.deepEqual(readdirSync(root), []);
    write('opencode.json', '{}\n');
    assert.match(run('init', root, '--dry-run').stderr, /--tools opencode +\(the agents marked: this project shows signs of them\)/);
    assert.equal(run('init', root, '--tools', 'opencode').status, 0);
    // A repeated init keeps the agents it recorded.
    assert.equal(run('init', root).status, 0);
  });
});

test('init names the documents of the project that the check does not accept', () => {
  inProject(({ root, read, write }) => {
    write('docs/adr/0001-record-architecture-decisions.md', '# 1. Record architecture decisions\n');
    write('docs/specs/overview.md', '# Overview\n');
    const done = run('init', root, '--tools', 'claude');
    assert.equal(done.status, 0, done.stderr);
    assert.match(done.stdout, /docs\/specs\/overview\.md: no front matter/);
    // An ADR in another format is history, which the check leaves alone.
    assert.match(done.stdout, /reports 1 problem\(s\)/);
    assert.doesNotMatch(done.stdout, /0001-record-architecture-decisions/);
    assert.equal(read('docs/adr/0001-record-architecture-decisions.md'), '# 1. Record architecture decisions\n');
    assert.equal(read('docs/specs/overview.md'), '# Overview\n');
    assert.doesNotMatch(run('init', root, '--dry-run').stdout, /no front matter/);
  });
  inProject(({ root }) => assert.doesNotMatch(run('init', root, '--tools', 'claude').stdout, /problem/));
});

test('update names them too, since a newer check may find what an older one passed over', () => {
  inProject(({ root, read, write }) => {
    run('init', root, '--tools', 'claude');
    assert.doesNotMatch(run('update', root).stdout, /problem/);
    write('docs/specs/overview.md', '# Overview\n');
    const done = run('update', root);
    assert.equal(done.status, 0, done.stderr);
    assert.match(done.stdout, /reports 1 problem\(s\)[^]*docs\/specs\/overview\.md: no front matter[^]*A newer version of the kit/);
    // The steps after a first install are not repeated.
    assert.doesNotMatch(done.stdout, /Next:/);
    assert.equal(read('docs/specs/overview.md'), '# Overview\n');
    assert.doesNotMatch(run('update', root, '--dry-run').stdout, /no front matter/);
    assert.doesNotMatch(run('uninstall', root).stdout, /no front matter/);
  });
});

test('agents that read one folder share the copy, and the Codex policy stays in it without Codex', () => {
  inProject(({ root, read, has }) => {
    install(root, { tools: ['codex', 'cursor', 'opencode'] });
    assert.deepEqual(walk(join(root, '.agents/skills/vel-spec')).sort(), ['SKILL.md', 'agents/openai.yaml']);
    assert.match(read('.agents/skills/vel-spec/SKILL.md'), /^disable-model-invocation: true$/m);
    assert.ok(!has('.claude') && !has('.github'));
    assert.deepEqual(JSON.parse(read('.velspek.json')).tools, ['codex', 'cursor', 'opencode']);
    assert.deepEqual(install(root), []);
    // Codex reads .agents/skills whatever was chosen, and runs a skill on its own when the policy is missing.
    assert.deepEqual(install(root, { tools: ['cursor', 'opencode'] }), ['updated  .velspek.json']);
    assert.deepEqual(walk(join(root, '.agents/skills/vel-spec')).sort(), ['SKILL.md', 'agents/openai.yaml']);
    assert.deepEqual(install(root, { tools: ['codex'] }), ['updated  .velspek.json']);
    install(root, { tools: ['claude'] });
    assert.ok(!has('.agents'));
  });
  inProject(({ root, read }) => {
    assert.equal(run('init', root, '--tools', 'cursor').status, 0);
    for (const skill of ['vel-implement', 'vel-investigate', 'vel-recall', 'vel-remember', 'vel-review', 'vel-spec']) assert.equal(read(`.agents/skills/${skill}/agents/openai.yaml`), 'policy:\n  allow_implicit_invocation: false\n');
  });
});

test('update and uninstall leave section 9 as the project has it', () => {
  inProject(({ root, read, write }) => {
    install(root);
    // An AGENTS.md of 0.2.0: section 9 holds lines that the block of this version has, or has otherwise.
    const before = '- Protected branches (never pushed to, section 6; mirror them in the deny rules of `.claude/settings.json`): main\n- Agent tooling: Claude Code skills in `.claude/skills/`; the same skills for Codex in `.agents/skills/`.\n';
    const section9 = read('AGENTS.md').slice(read('AGENTS.md').indexOf('## 9.')).replace(/^- Protected branches .*\n/m, before);
    write('AGENTS.md', read('AGENTS.md').replace(/## 9\.[\s\S]*$/, () => section9));
    install(root, { tools: ['copilot'] });
    assert.ok(read('AGENTS.md').endsWith(section9));
    uninstall(root);
    assert.equal(read('AGENTS.md'), `# AGENTS.md — Rules for AI agents\n\n${section9}`);
  });
});

test("a skill of the project with a kit skill's name stays as it is, with nothing put next to it", () => {
  inProject(({ root, read, write, has }) => {
    write('.agents/skills/vel-review/SKILL.md', '---\nname: vel-review\ndescription: ours\n---\n');
    const report = install(root, { tools: ['cursor'] });
    reports(report, 'kept     .agents/skills/vel-review/SKILL.md (not written by the kit; --force overwrites it)');
    assert.ok(!has('.agents/skills/vel-review/agents'));
    assert.ok(has('.agents/skills/vel-spec/agents/openai.yaml'));
    assert.ok(!('.agents/skills/vel-review/SKILL.md' in JSON.parse(read('.velspek.json')).files));
    install(root, { force: true });
    assert.equal(read('.agents/skills/vel-review/agents/openai.yaml'), 'policy:\n  allow_implicit_invocation: false\n');
  });
});

test('an install without Claude Code does not open a .claude/settings.json it never wrote', { skip: process.platform === 'win32' || process.getuid() === 0 }, () => {
  inProject(({ root, write }) => {
    write('.claude/settings.json', '{}\n');
    chmodSync(join(root, '.claude/settings.json'), 0o000);
    try {
      install(root, { tools: ['cursor'] });
      install(root, { tools: ['opencode'] });
      uninstall(root);
    } finally {
      chmodSync(join(root, '.claude/settings.json'), 0o644);
    }
  });
});

test('update removes the skills under the names of 0.2.0', () => {
  inProject(({ root, read, write, has }) => {
    install(root, { tools: ['claude'] });
    const manifest = JSON.parse(read('.velspek.json'));
    for (const name of ['spec', 'review']) {
      write(`.claude/skills/${name}/SKILL.md`, read(`.claude/skills/vel-${name}/SKILL.md`));
      manifest.files[`.claude/skills/${name}/SKILL.md`] = manifest.files[`.claude/skills/vel-${name}/SKILL.md`];
    }
    write('.claude/skills/review/SKILL.md', 'changed\n');
    write('.velspek.json', JSON.stringify(manifest));
    const report = install(root);
    reports(report, 'removed  .claude/skills/spec/SKILL.md');
    reports(report, 'kept     .claude/skills/review/SKILL.md (no longer in the kit, changed locally)');
    assert.ok(!has('.claude/skills/spec'));
  });
});

test('a skill changed locally keeps the Codex policy next to it when its agent goes, and on uninstall', () => {
  const POLICY = 'policy:\n  allow_implicit_invocation: false\n';
  inProject(({ root, read, write, has }) => {
    install(root, { tools: ['claude', 'cursor'] });
    write('.agents/skills/vel-review/SKILL.md', `${read('.agents/skills/vel-review/SKILL.md')}Our step.\n`);
    const report = install(root, { tools: ['claude'] });
    reports(report, 'kept     .agents/skills/vel-review/SKILL.md (no longer in the kit, changed locally)');
    reports(report, 'kept     .agents/skills/vel-review/agents/openai.yaml (next to .agents/skills/vel-review/SKILL.md, which stays)');
    assert.equal(read('.agents/skills/vel-review/agents/openai.yaml'), POLICY);
    assert.ok(!has('.agents/skills/vel-spec'));
  });
  inProject(({ root, read, write, has }) => {
    install(root, { tools: ['cursor'] });
    write('.agents/skills/vel-review/SKILL.md', `${read('.agents/skills/vel-review/SKILL.md')}Our step.\n`);
    uninstall(root);
    assert.equal(read('.agents/skills/vel-review/agents/openai.yaml'), POLICY);
    assert.ok(!has('.agents/skills/vel-spec'));
    // After the uninstall the changed skill is the project's own: a new install keeps it and leaves it there on the next uninstall.
    install(root, { tools: ['cursor'] });
    uninstall(root, { force: true });
    assert.deepEqual(readdirSync(join(root, '.agents/skills')), ['vel-review']);
  });
});

test("the step after init names only the agents that have the kit's vel-spec", () => {
  inProject(({ root, write }) => {
    write('.agents/skills/vel-spec/SKILL.md', '---\nname: vel-spec\ndescription: ours\n---\n');
    const done = run('init', root, '--tools', 'claude,cursor');
    assert.equal(done.status, 0, done.stderr);
    assert.match(done.stdout, /Write the first spec: \/vel-spec <TICKET> in Claude Code\.\n/);
  });
  inProject(({ root, write }) => {
    write('.agents/skills/vel-spec/SKILL.md', '---\nname: vel-spec\ndescription: ours\n---\n');
    assert.doesNotMatch(run('init', root, '--tools', 'cursor').stdout, /Write the first spec/);
  });
});

test('Copilot gets its skills under .github, next to what the project keeps there', () => {
  inProject(({ root, read, write, has }) => {
    write('.github/workflows/ci.yml', 'on: push\n');
    install(root, { tools: ['claude', 'copilot'] });
    assert.equal(read('.github/skills/vel-review/SKILL.md'), read('.claude/skills/vel-review/SKILL.md'));
    for (const folder of ['.github', '.claude']) assert.deepEqual(walk(join(root, `${folder}/skills/vel-review`)).sort(), ['SKILL.md', 'agents/openai.yaml']);
    assert.ok(!has('.agents'));
    install(root, { tools: ['claude'] });
    assert.deepEqual(walk(join(root, '.github')), ['workflows/ci.yml']);
  });
});

test('a list of agents takes names, numbers and all, in the order of the kit', () => {
  assert.deepEqual(parseTools('opencode, claude'), ['claude', 'opencode']);
  assert.deepEqual(parseTools('3 1,1'), ['claude', 'cursor']);
  assert.deepEqual(parseTools('all'), ['claude', 'codex', 'cursor', 'opencode', 'copilot']);
  for (const list of ['emacs', '0', '6', '1.5', '', ' , ']) assert.throws(() => parseTools(list), /choose from/, `'${list}'`);
  inProject(({ root, read }) => {
    assert.equal(run('init', root, '--tools', 'all').status, 0);
    assert.deepEqual(JSON.parse(read('.velspek.json')).tools, ['claude', 'codex', 'cursor', 'opencode', 'copilot']);
    assert.deepEqual(readdirSync(join(root, '.github/skills')).sort(), ['vel-implement', 'vel-investigate', 'vel-recall', 'vel-remember', 'vel-review', 'vel-spec']);
    assert.match(run('update', root, '--only', 'opencode').stdout, /removed  \.github\/skills\/vel-spec\/SKILL\.md/);
    assert.deepEqual(JSON.parse(read('.velspek.json')).tools, ['opencode']);
  });
});

test('the agents a project shows are the ones marked in the question', () => {
  inProject(({ root, write }) => {
    assert.deepEqual(detectTools(root), ['claude', 'codex']);
    write('opencode.json', '{}\n');
    write('.cursor/rules/style.mdc', 'tabs\n');
    assert.deepEqual(detectTools(root), ['cursor', 'opencode']);
    write('.github/workflows/ci.yml', 'on: push\n');
    write('CLAUDE.md', '@AGENTS.md\n');
    assert.deepEqual(detectTools(root), ['claude', 'cursor', 'opencode']);
  });
  inProject(({ root, write }) => {
    write('.github/agents/reviewer.agent.md', '---\nname: reviewer\n---\n');
    assert.deepEqual(detectTools(root), ['copilot']);
  });
});

test('the question of init takes the marked agents on Enter and asks again after a wrong answer', async () => {
  const ask = async (marked, ...lines) => {
    const output = new PassThrough();
    const tools = await askTools(marked, Readable.from(lines), output);
    return { tools, shown: output.read().toString() };
  };
  const marked = await ask(['claude', 'opencode'], '\n');
  assert.deepEqual(marked.tools, ['claude', 'opencode']);
  assert.match(marked.shown, /1\. \[x\] Claude Code +\.claude\/skills\n  2\. \[ \] Codex +\.agents\/skills\n/);
  assert.match(marked.shown, /4\. \[x\] OpenCode +\.agents\/skills\n/);
  const again = await ask(['claude'], 'emacs\n', '4, 1\n', 'all\n');
  assert.deepEqual(again.tools, ['claude', 'opencode']);
  assert.equal(count(again.shown, 'unknown agent emacs'), 1);
  assert.equal(count(again.shown, 'Enter for the marked ones'), 2);
  await assert.rejects(ask(['claude']), /no answer to the question/);
});

const noLinks = process.platform === 'win32';
const GUARD = 'docs/memory/sessions/.gitignore';
const COMMITTED_GUARD = 'docs/memory/.gitignore';
const RECORD = 'docs/memory/sessions/2026-12-27-1430-note.md';
const memoryOf = (read) => JSON.parse(read('.velspek.json')).memory;

// The files git would commit in a project, as `git add -A` takes them.
function committed(root) {
  if (!existsSync(join(root, '.git'))) execFileSync('git', ['init', '-q'], { cwd: root });
  execFileSync('git', ['-c', 'core.safecrlf=false', 'add', '-A'], { cwd: root });
  return execFileSync('git', ['ls-files'], { cwd: root, encoding: 'utf8' }).split('\n');
}

test('a personal memory stays out of git and a shared one does not, and the choice is kept', () => {
  inProject(({ root, read, write, has }) => {
    reports(install(root), 'note     the memory is personal: git is told to leave out the records');
    assert.equal(memoryOf(read), 'personal');
    write(RECORD, 'mine\n');
    // The rule for every clone is committed, the guard of this machine is not.
    assert.ok(committed(root).includes(COMMITTED_GUARD) && !committed(root).includes(GUARD) && !committed(root).includes(RECORD));
    assert.deepEqual(install(root), []);
    const report = install(root, { memory: 'shared' });
    for (const path of [GUARD, COMMITTED_GUARD]) reports(report, `removed  ${path}`);
    reports(report, 'note     the memory is shared: the records');
    assert.equal(memoryOf(read), 'shared');
    assert.ok(!has(GUARD) && !has(COMMITTED_GUARD) && committed(root).includes(RECORD));
    assert.deepEqual(install(root), []);
    // What is in git already is not taken out by an ignore rule, so the person is told.
    reports(install(root, { memory: 'personal' }), "git rm --cached 'docs/memory/sessions/*.md'");
    assert.ok(committed(root).includes(RECORD));
    execFileSync('git', ['rm', '-q', '--cached', 'docs/memory/sessions/*.md'], { cwd: root });
    assert.ok(!committed(root).includes(RECORD));
    assert.equal(read(RECORD), 'mine\n');
  });
  inProject(({ root, has }) => {
    assert.ok(!install(root, { memory: 'shared' }).some((line) => line.includes('memory is')));
    assert.ok(!has(GUARD) && !has(COMMITTED_GUARD));
  });
});

test('nothing another person does in git opens the personal records of this machine', () => {
  inProject(({ root, write, has }) => {
    install(root);
    write(RECORD, 'mine\n');
    committed(root);
    // A branch without the kit, or a pull of someone's uninstall: what is committed goes, what git does not know stays.
    rmSync(join(root, COMMITTED_GUARD));
    assert.ok(!committed(root).includes(RECORD) && has(GUARD));
  });
  inProject(({ root, read, write, has }) => {
    install(root);
    write(RECORD, 'mine\n');
    committed(root);
    // Someone made the memory shared, and this clone has pulled that.
    const { files, ...rest } = JSON.parse(read('.velspek.json'));
    for (const path of [GUARD, COMMITTED_GUARD]) delete files[path];
    write('.velspek.json', JSON.stringify({ ...rest, files, memory: 'shared' }));
    rmSync(join(root, COMMITTED_GUARD));
    for (let runs = 0; runs < 2; runs += 1) reports(install(root), `warning  the memory is shared, but ${GUARD} keeps the records of this folder out of git: when others may read them, run "npx velspek update --memory shared"`);
    assert.ok(has(GUARD) && !committed(root).includes(RECORD));
    // Only the person here opens them.
    reports(install(root, { memory: 'shared' }), 'note     the memory is shared: the records');
    assert.ok(!has(GUARD) && committed(root).includes(RECORD));
  });
});

test('a run says when git treats the records otherwise than the mode does', () => {
  inProject(({ root, write }) => {
    install(root);
    write(RECORD, 'mine\n');
    write(GUARD, '# mine\n');
    // The committed file is enough here, and not on a branch that does not have it, so the run says so.
    assert.ok(!committed(root).includes(RECORD));
    for (let runs = 0; runs < 2; runs += 1) reports(install(root), `warning  ${GUARD} does not keep the records out of git by itself`);
    // To git a space before the rule is a part of it, and one after it is not.
    write(GUARD, '  *\n');
    reports(install(root), `warning  ${GUARD} does not keep the records out of git by itself`);
    write(GUARD, '*  \n# mine\n');
    assert.ok(!install(root).some((line) => line.startsWith('warning')));
    write(GUARD, '# mine\n');
    write(COMMITTED_GUARD, '# mine\n');
    for (let runs = 0; runs < 2; runs += 1) reports(install(root), `warning  git does not leave out the records in docs/memory/sessions, though the memory is personal`);
    reports(uninstall(root, { dryRun: true }), 'kept     the memory records');
    reports(uninstall(root), 'warning  git does not leave out the records');
    install(root, { force: true });
    assert.ok(!committed(root).includes(RECORD));
  });
  inProject(({ root, write }) => {
    // The rules leave out a record as such, and not the one that is there.
    install(root);
    write(RECORD, 'mine\n');
    write(GUARD, '*\n!*-note.md\n');
    write(COMMITTED_GUARD, '# mine\n');
    execFileSync('git', ['init', '-q'], { cwd: root });
    reports(install(root), 'warning  git does not leave out 1 of the records in docs/memory/sessions');
    assert.ok(committed(root).includes(RECORD));
    reports(install(root, { force: true }), 'warning  git has 1 of the records in docs/memory/sessions already');
  });
  inProject(({ root, write }) => {
    // The records of a shared memory are in git still after an uninstall and a personal install.
    install(root, { memory: 'shared' });
    write(RECORD, 'ours\n');
    committed(root);
    uninstall(root);
    for (let runs = 0; runs < 2; runs += 1) reports(install(root, { memory: 'personal' }), 'warning  git has 1 of the records in docs/memory/sessions already');
    execFileSync('git', ['rm', '-q', '--cached', 'docs/memory/sessions/*.md'], { cwd: root });
    assert.deepEqual(install(root), []);
  });
  inProject(({ root, read, write }) => {
    write('.gitignore', 'docs/memory/sessions/*.md\n');
    committed(root);
    reports(install(root, { memory: 'shared' }), 'warning  the memory is shared, but .gitignore keeps the records of this folder out of git: change the rule there');
    assert.equal(memoryOf(read), 'shared');
  });
  inProject(({ root, write }) => {
    // A rule for some names only, and a file that is no record.
    install(root, { memory: 'shared' });
    write(RECORD, 'ours\n');
    write('docs/memory/sessions/.DS_Store', 'x');
    execFileSync('git', ['init', '-q'], { cwd: root });
    assert.deepEqual(install(root), []);
    write('.gitignore', `${readFileSync(join(root, '.gitignore'), 'utf8')}docs/memory/sessions/*-note.md\n`);
    reports(install(root), 'warning  the memory is shared, but git leaves out 1 of the records in docs/memory/sessions by a rule for some names');
  });
});

test('a run says when the records are those of another project', { skip: noLinks }, () => {
  inProject(({ root: other, write }) => {
    install(other);
    write(RECORD, 'theirs\n');
    inProject(({ root }) => {
      mkdirSync(join(root, 'docs/memory'), { recursive: true });
      symlinkSync(join(other, 'docs/memory/sessions'), join(root, 'docs/memory/sessions'));
      reports(install(root), 'warning  docs/memory/sessions leads out of the project through a symbolic link, so its records are not read');
    });
  });
});

test('an update of a kit without a memory makes it personal and says so once', () => {
  inProject(({ root, read, write }) => {
    install(root);
    const { memory, ...before } = JSON.parse(read('.velspek.json'));
    for (const path of Object.keys(before.files)) {
      if (!/docs\/memory|vel-re(member|call)/.test(path)) continue;
      rmSync(join(root, path));
      delete before.files[path];
    }
    write('.velspek.json', JSON.stringify(before));
    assert.match(run('update', root).stdout, /note     the memory is personal/);
    assert.equal(memoryOf(read), 'personal');
    assert.match(run('update', root).stdout, /already up to date/);
  });
});

test('uninstall leaves the memory records, and personal ones out of git', () => {
  inProject(({ root, read, write, has }) => {
    install(root);
    write(RECORD, 'mine\n');
    // A clone that had no guard of its own yet gets it, since the committed one goes with the kit.
    rmSync(join(root, GUARD));
    reports(uninstall(root), `kept     the memory records in docs/memory/sessions, and ${GUARD}`);
    assert.ok(!has(COMMITTED_GUARD));
    assert.equal(read(RECORD), 'mine\n');
    assert.ok(!has('docs/memory/README.md') && !committed(root).includes(RECORD));
    // A reinstall as shared takes away what the uninstall left.
    reports(install(root, { memory: 'shared' }), `removed  ${GUARD}`);
    assert.ok(committed(root).includes(RECORD));
    uninstall(root);
    assert.ok(has(RECORD) && !has(GUARD));
    // The text of chats that an import left is named, since nothing clears it any more.
    install(root);
    write('docs/memory/.import/abcdef01.md', 'private\n');
    reports(uninstall(root), 'kept     docs/memory/.import, which /vel-remember all made and which may hold the text of your chats');
    assert.ok(has('docs/memory/.import/abcdef01.md'));
    rmSync(join(root, GUARD));
    // Rules the project wrote there are its own.
    write(GUARD, 'drafts-*\n');
    install(root, { memory: 'shared' });
    assert.equal(read(GUARD), 'drafts-*\n');
    const report = install(root, { memory: 'personal' });
    reports(report, `kept     ${GUARD} (not written by the kit`);
    reports(report, `warning  ${GUARD} does not keep the records out of git by itself`);
    install(root, { force: true });
    assert.equal(read(GUARD), '*\n');
  });
});

test('--memory names the mode on the command line', () => {
  inProject(({ root, read }) => {
    assert.match(run('init', root, '--tools', 'claude', '--memory', 'public').stderr, /unknown memory mode public: choose personal or shared/);
    assert.match(run('init', root, '--tools', 'claude', '--memory').stderr, /no memory mode named/);
    assert.deepEqual(readdirSync(root), []);
    assert.equal(run('init', root, '--tools', 'claude', '--memory', 'shared').status, 0);
    assert.equal(memoryOf(read), 'shared');
    assert.match(run('uninstall', root, '--memory', 'shared').stderr, /takes no --memory/);
    assert.match(run('update', root, '--memory', 'personal').stdout, new RegExp(`added    ${GUARD.replaceAll('.', '\\.')}`));
    assert.equal(memoryOf(read), 'personal');
  });
});

test('the question about the memory takes the marked mode on Enter and asks again after a wrong answer', async () => {
  const ask = async (marked, ...lines) => {
    const output = new PassThrough();
    const mode = await askMemory(marked, Readable.from(lines), output);
    return { mode, shown: output.read().toString() };
  };
  const first = await ask(undefined, '\n');
  assert.equal(first.mode, 'personal');
  assert.match(first.shown, /1\. \[x\] personal .*not in a new clone or worktree\n  2\. \[ \] shared /);
  assert.equal((await ask('shared', '\n')).mode, 'shared');
  const again = await ask('personal', 'both\n', '2\n');
  assert.equal(again.mode, 'shared');
  assert.equal(count(again.shown, 'unknown memory mode both'), 1);
  assert.equal(parseMemory('1'), 'personal');
  await assert.rejects(ask('personal'), /no answer to the question.*--memory <mode>/);
});

test('a check.mjs changed locally does not stop the scripts of the memory', () => {
  inProject(({ root, read, write }) => {
    install(root);
    // As in an update from a version whose check.mjs shared nothing: the changed file is kept, and the new scripts come next to it.
    write('docs/specs/_tools/check.mjs', "console.log('ok');\n");
    for (let runs = 0; runs < 2; runs += 1) {
      const report = install(root);
      reports(report, 'kept     docs/specs/_tools/check.mjs (changed locally');
      reports(report, "warning  the kit's scripts work together, and docs/specs/_tools/check.mjs is not the one of");
    }
    for (const script of ['recall', 'chats']) {
      const { status, stdout } = spawnSync(process.execPath, [join(root, `docs/memory/_tools/${script}.mjs`), '--help'], { encoding: 'utf8' });
      assert.equal(status, 0);
      assert.match(stdout, /^Usage: /);
    }
    assert.equal(read('docs/specs/_tools/check.mjs'), "console.log('ok');\n");
  });
  inProject(({ root, write }) => {
    write('docs/specs/_tools/documents.mjs', 'export const mine = 1;\n');
    reports(install(root), "warning  the kit's scripts work together, and docs/specs/_tools/documents.mjs is not the one of");
  });
});

test('init ends well when a file is where the folder of the records would be', () => {
  inProject(({ root, write }) => {
    write('docs/memory/sessions', 'a file\n');
    const { status, stdout } = run('init', root, '--tools', 'claude', '--memory', 'shared');
    assert.equal(status, 0);
    assert.match(stdout, /docs\/memory\/sessions: is not a folder, so no record can be written there/);
    assert.match(run('init', root, '--tools', 'claude', '--memory', 'personal').stderr, /docs\/memory\/sessions is a file, and the kit needs a folder there/);
  });
});

test('init does not print what a private record says', () => {
  inProject(({ root, write }) => {
    write(RECORD, '---\ndate: 2026-12-27T14:30+02:00\nPRIVATE\ncommit: PRIVATE\ntags: PRIVATE\nsources: PRIVATE\nsupersedes: PRIVATE.md\n---\n\n## PRIVATE\n\n## PRIVATE\n\n## Facts\n\n- PRIVATE\n\n## Decisions\n\n- PRIVATE\n');
    const { stdout } = run('init', root, '--tools', 'claude');
    assert.match(stdout, /line 16 under 'Facts' needs a mark/);
    assert.match(stdout, /line 3 of the front matter is not 'key: value'/);
    assert.ok(!stdout.includes('PRIVATE'));
  });
});

test('the settings allow the search in the memory', () => {
  for (const rule of ['Bash(node docs/memory/_tools/recall.mjs)', 'Bash(node docs/memory/_tools/recall.mjs *)', 'Bash(git hash-object *)']) assert.ok(KIT_SETTINGS.allow.includes(rule), rule);
});

test('the kit warns when package.json lists it as a dependency, and runs all the same', () => {
  inProject(({ root, write }) => {
    assert.equal(dependencyWarning(root), null);
    write('package.json', '{ "name": "app", "dependencies": { "left-pad": "^1.0.0" } }\n');
    assert.equal(dependencyWarning(root), null);
    write('package.json', '{ not json');
    assert.equal(dependencyWarning(root), null);
    for (const field of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
      write('package.json', JSON.stringify({ name: 'app', [field]: { velspek: '^0.3.0' } }));
      assert.match(dependencyWarning(root), new RegExp(`in the ${field} of package\\.json.*npm uninstall velspek.*npx velspek@latest`));
    }
    const warned = run('init', root, '--tools', 'claude');
    assert.equal(warned.status, 0);
    assert.match(warned.stderr, /^velspek: velspek is in the peerDependencies of package\.json/);
    assert.match(warned.stdout, /installed/);
    write('package.json', '{ "name": "app" }\n');
    assert.equal(run('update', root).stderr, '');
  });
});


// Runs `body` in a project where the skill folder of one agent is a link to the folder of the other, once in each direction.
function withLinkedSkills(body) {
  for (const [link, folder] of [['.agents', '.claude'], ['.claude', '.agents']]) {
    inProject((project) => {
      mkdirSync(join(project.root, folder, 'skills'), { recursive: true });
      mkdirSync(join(project.root, link));
      symlinkSync(`../${folder}/skills`, join(project.root, link, 'skills'));
      body({ ...project, link: `${link}/skills`, folder: `${folder}/skills` });
    });
  }
}

const SKILLS = ['vel-implement', 'vel-investigate', 'vel-recall', 'vel-remember', 'vel-review', 'vel-spec'];
const isLink = (root, path) => lstatSync(join(root, path)).isSymbolicLink();

test('agents whose skill folders are one through a symbolic link share the files through init, update, uninstall and init again', { skip: noLinks }, () => {
  withLinkedSkills(({ root, has, link, folder }) => {
    const whole = () => SKILLS.every((name) => has(`${folder}/${name}/SKILL.md`) && has(`${folder}/${name}/agents/openai.yaml`));
    install(root, { tools: ['claude', 'codex'] });
    assert.ok(whole());
    for (const tools of [['claude'], ['codex'], ['claude', 'codex']]) {
      install(root, { tools });
      assert.ok(whole(), tools.join());
      assert.deepEqual(install(root), []);
    }
    for (const leave of [() => uninstall(root), () => install(root, { tools: ['copilot'] })]) {
      leave();
      assert.ok(!has(folder));
      assert.ok(isLink(root, link));
      install(root, { tools: ['claude', 'codex'] });
      assert.ok(whole());
      assert.ok(isLink(root, link));
      assert.deepEqual(install(root), []);
    }
  });
});

test('a skill the kit wrote is still the kit\'s when another agent reaches it through a symbolic link', { skip: noLinks }, () => {
  withLinkedSkills(({ root, read, write, has, folder }) => {
    const [from, to] = folder.startsWith('.claude') ? ['claude', 'codex'] : ['codex', 'claude'];
    install(root, { tools: [from] });
    // The skills as an earlier version of the kit wrote them.
    const manifest = JSON.parse(read('.velspek.json'));
    for (const name of SKILLS) {
      write(`${folder}/${name}/SKILL.md`, `# ${name} of an earlier version\n`);
      manifest.files[`${folder}/${name}/SKILL.md`] = sha(`# ${name} of an earlier version\n`);
    }
    write('.velspek.json', JSON.stringify(manifest));
    const report = install(root, { tools: [to] });
    assert.ok(!report.some((line) => line.startsWith('kept')), JSON.stringify(report));
    for (const name of SKILLS) {
      assert.equal(read(`${folder}/${name}/SKILL.md`), readFileSync(join(KIT, `template/skills/${name}/SKILL.md`), 'utf8').replace(/\r\n/g, '\n'));
      assert.ok(has(`${folder}/${name}/agents/openai.yaml`));
    }
    uninstall(root);
    assert.ok(!has(folder));
  });
});

test('a file two agents reach is written once, and a link in place of a skill file goes with the file', { skip: noLinks }, () => {
  withLinkedSkills(({ root }) => {
    const written = [];
    const { writeFileSync: original } = fs;
    fs.writeFileSync = (path, ...rest) => {
      original(path, ...rest);
      written.push(fs.realpathSync(path));
    };
    syncBuiltinESMExports();
    try {
      install(root, { tools: ['claude', 'codex'] });
    } finally {
      fs.writeFileSync = original;
      syncBuiltinESMExports();
    }
    const skills = written.filter((path) => path.includes('vel-'));
    assert.equal(skills.length, 2 * SKILLS.length);
    assert.equal(new Set(skills).size, skills.length);
  });
  for (const [link, folder] of [['.agents', '.claude'], ['.claude', '.agents']]) {
    inProject(({ root, has }) => {
      install(root, { tools: ['claude', 'codex'] });
      rmSync(join(root, link, 'skills/vel-spec/SKILL.md'));
      symlinkSync(`../../../${folder}/skills/vel-spec/SKILL.md`, join(root, link, 'skills/vel-spec/SKILL.md'));
      assert.deepEqual(install(root), []);
      uninstall(root);
      assert.deepEqual(readdirSync(root), ['.gitignore']);
      install(root, { tools: ['claude', 'codex'] });
      assert.ok(has('.claude/skills/vel-spec/SKILL.md') && has('.agents/skills/vel-spec/SKILL.md'));
    });
  }
});

test('init creates the folder inside the project that a symbolic link names, as in a fresh clone', { skip: noLinks }, () => {
  inProject(({ root, has }) => {
    mkdirSync(join(root, '.agents'));
    symlinkSync('../.claude/skills', join(root, '.agents/skills'));
    install(root, { dryRun: true, tools: ['codex'] });
    assert.deepEqual(readdirSync(root), ['.agents']);
    install(root, { tools: ['codex'] });
    assert.ok(has('.claude/skills/vel-spec/SKILL.md'));
    assert.ok(isLink(root, '.agents/skills'));
  });
  inProject(({ root, write }) => {
    write('.claude', 'a file\n');
    mkdirSync(join(root, '.agents'));
    symlinkSync('../.claude/skills', join(root, '.agents/skills'));
    assert.throws(() => install(root, { tools: ['codex'] }), /\.claude is a file, and the kit needs a folder there for \.agents\/skills/);
    assert.deepEqual(readdirSync(root).sort(), ['.agents', '.claude']);
  });
});

test('a symbolic link that leads out of the project, or nowhere, stops the run before anything is written', { skip: noLinks }, () => {
  inProject(({ root: parent }) => {
    const root = join(parent, 'project');
    const outside = join(parent, 'outside');
    mkdirSync(root);
    mkdirSync(outside);
    symlinkSync(outside, join(root, 'docs'));
    assert.throws(() => install(root, { dryRun: true }), /docs\/\S+ leads out of the project through a symbolic link/);
    assert.throws(() => install(root), /leads out of the project/);
    assert.deepEqual(readdirSync(outside), []);
    assert.deepEqual(readdirSync(root), ['docs']);

    rmSync(join(root, 'docs'));
    install(root, { tools: ['claude'] });
    renameSync(join(root, '.claude/skills'), join(outside, 'skills'));
    symlinkSync(join(outside, 'skills'), join(root, '.claude/skills'));
    const before = snapshot(outside);
    assert.throws(() => uninstall(root), /\.claude\/skills\/\S+ leads out of the project/);
    assert.deepEqual(snapshot(outside), before);
    assert.ok(existsSync(join(root, '.velspek.json')));

    rmSync(join(root, '.claude/skills'));
    symlinkSync(join(parent, 'nowhere'), join(root, '.claude/skills'));
    assert.throws(() => install(root), /\.claude\/skills is a symbolic link that leads nowhere/);
  });
});

test('a permission rule taken out by hand stays out, unless forced', () => {
  inProject(({ root, read, write }) => {
    install(root);
    const settings = JSON.parse(read('.claude/settings.json'));
    settings.permissions.allow = settings.permissions.allow.filter((rule) => rule !== 'Bash(cat *)');
    write('.claude/settings.json', `${JSON.stringify(settings, null, 2)}\n`);
    assert.deepEqual(install(root), ["kept     .claude/settings.json without the kit's Bash(cat *), taken out after the kit added them; --force adds them again"]);
    assert.ok(!read('.claude/settings.json').includes('Bash(cat *)'));
    assert.deepEqual(install(root, { force: true }), ['updated  .claude/settings.json']);
    assert.ok(read('.claude/settings.json').includes('Bash(cat *)'));
    assert.equal(JSON.parse(read('.velspek.json')).pending, undefined);
    assert.deepEqual(install(root), []);

    write('.claude/settings.json', '{}\n');
    assert.deepEqual(install(root), [`kept     .claude/settings.json without ${KIT_SETTINGS.allow.length + KIT_SETTINGS.deny.length} of the kit's rules, taken out after the kit added them; --force adds them again`]);
    assert.equal(read('.claude/settings.json'), '{}\n');
  });
});

test('a settings file that is missing as a whole is written again, as in a clone that ignores .claude', () => {
  inProject(({ root, read }) => {
    install(root, { tools: ['claude'] });
    rmSync(join(root, '.claude'), { recursive: true });
    reports(install(root), 'added    .claude/settings.json');
    assert.deepEqual(JSON.parse(read('.claude/settings.json')).permissions, KIT_SETTINGS);
    assert.deepEqual(install(root), []);
  });
});

test('a run stopped around the settings knows which rules it added there', { skip: process.platform === 'win32' || process.getuid() === 0 }, () => {
  inProject(({ root, read, write, has }) => {
    write('.gitignore', 'node_modules/\n');
    chmodSync(join(root, '.gitignore'), 0o444);
    assert.throws(() => install(root), /EACCES/);
    assert.deepEqual(JSON.parse(read('.velspek.json')).pending, KIT_SETTINGS);
    chmodSync(join(root, '.gitignore'), 0o644);
    install(root);
    assert.equal(JSON.parse(read('.velspek.json')).pending, undefined);
    uninstall(root);
    assert.ok(!has('.claude/settings.json'));
  });
  inProject(({ root, read, write }) => {
    write('.claude/settings.json', '{}\n');
    chmodSync(join(root, '.claude/settings.json'), 0o444);
    assert.throws(() => install(root), /EACCES/);
    chmodSync(join(root, '.claude/settings.json'), 0o644);
    install(root);
    assert.deepEqual(JSON.parse(read('.claude/settings.json')).permissions, KIT_SETTINGS);
  });
});

test('a run stopped while it takes the rules out leaves them to the next run, or to uninstall', { skip: process.platform === 'win32' || process.getuid() === 0 }, () => {
  for (const finish of [(root) => install(root), (root) => install(root, { tools: ['codex'] }), (root) => uninstall(root)]) {
    inProject(({ root, read, write }) => {
      write('.claude/settings.json', '{ "model": "x" }\n');
      install(root, { tools: ['claude', 'codex'] });
      chmodSync(join(root, '.claude/settings.json'), 0o444);
      assert.throws(() => install(root, { tools: ['codex'] }), /EACCES/);
      chmodSync(join(root, '.claude/settings.json'), 0o644);
      finish(root);
      assert.deepEqual(JSON.parse(read('.claude/settings.json')), { model: 'x', permissions: { allow: [], deny: [] } });
    });
  }
  // Stopped after the rules are out: Claude Code chosen again gets them back.
  inProject(({ root, read, write }) => {
    install(root, { tools: ['claude', 'codex'] });
    write('.gitignore', 'node_modules/\n');
    chmodSync(join(root, '.gitignore'), 0o444);
    assert.throws(() => install(root, { tools: ['codex'] }), /EACCES/);
    chmodSync(join(root, '.gitignore'), 0o644);
    install(root, { tools: ['claude', 'codex'] });
    assert.deepEqual(JSON.parse(read('.claude/settings.json')).permissions, KIT_SETTINGS);
  });
});

test('a rule taken out by hand stays out when a run that adds another one is stopped', { skip: process.platform === 'win32' || process.getuid() === 0 }, () => {
  inProject(({ root, read, write }) => {
    install(root);
    const without = (rules, ...gone) => ({ ...rules, allow: rules.allow.filter((rule) => !gone.includes(rule)) });
    write('.claude/settings.json', JSON.stringify({ permissions: without(KIT_SETTINGS, 'Bash(cat *)', 'Bash(wc *)') }));
    // As if the installed version of the kit had no rule for wc yet.
    const manifest = JSON.parse(read('.velspek.json'));
    write('.velspek.json', JSON.stringify({ ...manifest, settings: without(manifest.settings, 'Bash(wc *)') }));
    chmodSync(join(root, '.claude/settings.json'), 0o444);
    assert.throws(() => install(root), /EACCES/);
    chmodSync(join(root, '.claude/settings.json'), 0o644);
    reports(install(root), "without the kit's Bash(cat *)");
    const { allow } = JSON.parse(read('.claude/settings.json')).permissions;
    assert.ok(allow.includes('Bash(wc *)'));
    assert.ok(!allow.includes('Bash(cat *)'));
  });
});

test('the record of a newer velspek stops the run, unless forced', () => {
  inProject(({ root, read, write }) => {
    install(root);
    const manifest = JSON.parse(read('.velspek.json'));
    write('.velspek.json', JSON.stringify({ ...manifest, version: '99.0.0' }));
    const before = snapshot(root);
    assert.throws(() => install(root), /written by velspek 99\.0\.0.*--force/);
    assert.throws(() => uninstall(root), /written by velspek 99\.0\.0/);
    const failed = run('update', root);
    assert.equal(failed.status, 1);
    assert.match(failed.stderr, /^velspek: \.velspek\.json was written by velspek 99\.0\.0/);
    assert.deepEqual(snapshot(root), before);
    install(root, { force: true });
    assert.equal(JSON.parse(read('.velspek.json')).version, manifest.version);
  });
});

test('a run names the skills of 0.2.0 that the project text of AGENTS.md still calls', () => {
  inProject(({ root, read, write }) => {
    install(root);
    write('AGENTS.md', edit(read('AGENTS.md'), ['- Layout:', '- Layout: specs in `docs/specs/`, reviews in src/review/'], ['- Integration branch (PR target):', '- Integration branch (PR target and the base of `/review` diffs): develop\n- Agent tooling: skills `/spec`, `/implement`, `/review`, `/investigate`; `$spec` in Codex']));
    // A run of the version installed says nothing: the names may be the project's own.
    assert.deepEqual(install(root), []);
    write('.velspek.json', edit(read('.velspek.json'), [/"version": "[^"]*"/.exec(read('.velspek.json'))[0], '"version": "0.2.0"']));
    reports(install(root), "note     AGENTS.md names /review, /spec, /implement, /investigate, $spec outside the kit's block, the skills of 0.2.0, now /vel-review, /vel-spec, /vel-implement, /vel-investigate, $vel-spec: an agent follows the project's text over the block, so change the lines that mean these skills by hand");
    assert.deepEqual(install(root), []);
  });
});

test('a run warns when AGENTS.md is past what Codex reads by default', () => {
  inProject(({ root, write }) => {
    write('AGENTS.md', `# Our rules\n\n${'- A rule of the project that takes some room.\n'.repeat(300)}`);
    reports(install(root, { dryRun: true }), 'warning  AGENTS.md is 33.');
    reports(install(root), 'Codex reads only the first 32 KiB of AGENTS.md files by default');
    reports(install(root), 'warning  AGENTS.md');
    assert.ok(!install(root, { tools: ['claude'] }).some((line) => line.startsWith('warning')));
    assert.deepEqual(install(root), []);
  });
  inProject(({ root }) => {
    assert.ok(!install(root).some((line) => line.startsWith('warning')));
  });
});
