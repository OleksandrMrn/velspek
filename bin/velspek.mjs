#!/usr/bin/env node
// velspek: installs, updates and removes the spec-driven development kit in a repository.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

import { check } from '../template/docs/specs/_tools/check.mjs';

const KIT = join(dirname(fileURLToPath(import.meta.url)), '..');
const TEMPLATE = join(KIT, 'template');
const VERSION = JSON.parse(readFileSync(join(KIT, 'package.json'), 'utf8')).version;
const MANIFEST = '.velspek.json';
const SETTINGS = '.claude/settings.json';
// The files next to SKILL.md in every copy of a skill. Agents read each other's folders whichever agents were chosen, so every copy carries what
// each agent needs to keep a skill to explicit invocation: Codex ignores `disable-model-invocation` and takes it from its policy file.
const SKILL_FILES = { 'agents/openai.yaml': 'policy:\n  allow_implicit_invocation: false\n' };
// The agents the kit installs its skills for; a new agent is one entry here. `skills` is the folder the agent reads them from, and agents may share one;
// `call` is how a person invokes a skill, `detect` the paths that show a project uses the agent,
// `settings` says that the permission rules in .claude/settings.json are its own, and `next` is a step for the person after `init`.
const ADAPTERS = {
  claude: { label: 'Claude Code', skills: '.claude/skills', call: '/', detect: ['.claude', 'CLAUDE.md'], settings: true, next: `For each protected branch other than main, mirror the deny rules in ${SETTINGS}.` },
  codex: { label: 'Codex', skills: '.agents/skills', call: '$', detect: ['.codex'] },
  cursor: { label: 'Cursor', skills: '.agents/skills', call: '/', detect: ['.cursor', '.cursorrules'] },
  opencode: { label: 'OpenCode', skills: '.agents/skills', call: '@', detect: ['.opencode', 'opencode.json', 'opencode.jsonc'] },
  copilot: { label: 'GitHub Copilot in VS Code', skills: '.github/skills', call: '/', detect: ['.github/copilot-instructions.md', '.github/skills', '.github/prompts', '.github/agents'] },
};
const TOOLS = Object.keys(ADAPTERS);
// The agents marked in the question of `init` in a project that shows none, and what `install` takes when it is given none.
const DEFAULT_TOOLS = ['claude', 'codex'];
// Who has the memory records of a project: the machine they were written on, or everyone, through git.
const MEMORY = ['personal', 'shared'];
const RECORDS = 'docs/memory/sessions';
// Where the import of earlier chats keeps its files, out of git by a rule of its own.
const IMPORT = 'docs/memory/.import';
// Two files keep personal records out of git. The first is committed, so the choice holds in every new clone. The second ignores itself and is only on this
// machine, so nothing git does takes it away: not a branch without the first one, nor a pull of someone's uninstall or change to a shared memory.
const GUARD = `${RECORDS}/.gitignore`;
const GUARDS = new Map([['docs/memory/.gitignore', '/sessions/\n'], [GUARD, '*\n']]);
// Sections 0–8 of AGENTS.md live between the two markers; everything outside them belongs to the project.
const START = /<!-- velspek:start[^>]*-->/;
const END = /<!-- velspek:end -->/;
const BLOCK = new RegExp(`${START.source}[\\s\\S]*${END.source}`);
const BLOCK_AND_GAP = new RegExp(`${BLOCK.source}(\\r?\\n)*`);
const SECTION_9 = /^## 9\. Project-specific[ \t]*\r?$/gm;
// The skills of 0.2.0 as a person invoked them, such as `/review` or `$spec`; section 9 of 0.2.0 named them.
const LEGACY = /(?:^|[\s`(])([/$](?:spec|implement|review|investigate))\b/gm;
// The bytes of AGENTS.md files that Codex reads by default.
const CODEX_LIMIT = 32 * 1024;
const USAGE = `velspek ${VERSION}: a spec-driven development kit for AI coding agents

Usage: npx velspek <command> [directory] [options]

  init        install the kit into the directory (default: the current one)
  update      bring an installed kit to this version
  uninstall   remove the kit; specs, ADRs, investigations and memory records stay

  --dry-run            show what would change, write nothing
  --force              overwrite or remove kit files that were changed locally, add back
                       permission rules taken out by hand, go back from a newer version
  --tools <list>       init, update: the agents to install the skills for, of ${TOOLS.join(', ')}, or all;
                       without it init asks in a terminal and stops without one,
                       and update keeps the agents installed
  --memory <mode>      init, update: personal keeps the memory records out of git, shared
                       leaves them to be committed; without it a terminal asks once,
                       and with no terminal a project that has no choice yet gets personal`;

// A checkout may turn line endings into CRLF. Text is compared and hashed with LF, and written with the endings its file has.
const lf = (text) => text.replace(/\r\n/g, '\n');
const withEndingsOf = (file, text) => (file.includes('\r\n') ? text.replace(/\n/g, '\r\n') : text);
const sha = (text) => createHash('sha256').update(lf(text)).digest('hex');
const readText = (path) => (existsSync(path) ? readFileSync(path, 'utf8') : null);
const template = (path) => lf(readFileSync(join(TEMPLATE, path), 'utf8'));

function walk(dir, prefix = '') {
  return readdirSync(join(dir, prefix), { withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory()) return walk(dir, `${prefix}${entry.name}/`);
    return entry.name === '.DS_Store' ? [] : [`${prefix}${entry.name}`];
  });
}

// The files the kit owns in a repository, by path: one copy of each skill in the folder of each chosen agent, the same in every folder,
// so agents that share a folder share the copy.
function payload(tools, memory) {
  const files = new Map(walk(join(TEMPLATE, 'docs')).sort().map((path) => [`docs/${path}`, template(`docs/${path}`)]));
  const folders = [...new Set(tools.map((tool) => ADAPTERS[tool].skills))];
  for (const name of walk(join(TEMPLATE, 'skills')).sort().map((path) => dirname(path))) {
    const copy = { 'SKILL.md': template(`skills/${name}/SKILL.md`), ...SKILL_FILES };
    for (const folder of folders) for (const [path, text] of Object.entries(copy)) files.set(`${folder}/${name}/${path}`, text);
  }
  if (memory === 'personal') for (const [path, text] of GUARDS) files.set(path, text);
  return files;
}

// The agents named in a list such as "claude,opencode", "1 3" (their numbers in the question of `init`) or "all", in the order of ADAPTERS.
export function parseTools(list) {
  const named = list.split(/[\s,]+/).filter(Boolean).flatMap((word) => (word === 'all' ? TOOLS : [TOOLS[Number(word) - 1] ?? word]));
  const unknown = named.filter((name) => !TOOLS.includes(name));
  if (unknown.length || !named.length) throw new Error(`${unknown.length ? `unknown agent ${unknown.join(', ')}` : 'no agent named'}: choose from ${TOOLS.join(', ')}, or all`);
  return TOOLS.filter((tool) => named.includes(tool));
}

// The agents a project shows signs of, or the default pair when it shows none.
export function detectTools(root) {
  const found = TOOLS.filter((tool) => ADAPTERS[tool].detect.some((path) => existsSync(join(root, path))));
  return found.length ? found : DEFAULT_TOOLS;
}

// The agents to choose from, one per line, as the question of `init` and the error without a terminal list them.
const agentRows = (marked = []) => {
  const width = Math.max(...TOOLS.map((tool) => ADAPTERS[tool].label.length));
  return TOOLS.map((tool, index) => `  ${index + 1}. [${marked.includes(tool) ? 'x' : ' '}] ${ADAPTERS[tool].label.padEnd(width)}  ${ADAPTERS[tool].skills}`).join('\n');
};

// Puts a question until `parse` takes the answer; `option` is what answers it on the command line.
async function ask({ text, question, parse, option }, input, output) {
  output.write(`${text}\n\n${question}`);
  const lines = createInterface({ input });
  try {
    for await (const line of lines) {
      try {
        return parse(line.trim());
      } catch (error) {
        output.write(`${error.message}\n${question}`);
      }
    }
  } finally {
    lines.close();
  }
  throw new Error(`no answer to the question: nothing was installed; "${option}" answers it without asking`);
}

// Asks which agents to install the skills for, with `marked` as the answer to an empty line, until the answer names agents.
export function askTools(marked, input = process.stdin, output = process.stdout) {
  return ask({
    text: `Which agents should the kit install its skills for?\n\n${agentRows(marked)}`,
    question: 'Numbers or names separated by commas, "all", or Enter for the marked ones: ',
    parse: (line) => parseTools(line || marked.join(',')),
    option: '--tools <list>',
  }, input, output);
}

// The memory mode named by a word or its number in the question.
export function parseMemory(word) {
  const mode = MEMORY[Number(word) - 1] ?? word;
  if (!MEMORY.includes(mode)) throw new Error(`${word ? `unknown memory mode ${word}` : 'no memory mode named'}: choose ${MEMORY.join(' or ')}`);
  return mode;
}

// Asks who has the memory records, with `marked` as the answer to an empty line.
export function askMemory(marked = MEMORY[0], input = process.stdin, output = process.stdout) {
  const mark = (mode) => (mode === marked ? 'x' : ' ');
  return ask({
    text: `Who should have the memory records, what /vel-remember saves from conversations in ${RECORDS}?\n\n  1. [${mark('personal')}] personal  not in git: only on this machine, not in a new clone or worktree\n  2. [${mark('shared')}] shared    committed like the other docs: everyone with the repository reads them`,
    question: 'Number or name, or Enter for the marked one: ',
    parse: (line) => parseMemory(line || marked),
    option: '--memory <mode>',
  }, input, output);
}

// A warning when package.json of the project lists the kit among its dependencies, or null. The kit is run with npx and needs no install;
// as a dependency it only pins a version, which `npx velspek` then runs from node_modules in place of the newest. A package.json that is not JSON is not the kit's to judge.
export function dependencyWarning(root) {
  let manifest;
  try {
    manifest = JSON.parse(readText(join(root, 'package.json')) ?? 'null');
  } catch {
    return null;
  }
  const field = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'].find((name) => manifest?.[name]?.velspek !== undefined);
  if (!field) return null;
  return `velspek is in the ${field} of package.json. The kit needs no install: npx runs it, and as a dependency it makes "npx velspek" run the copy in node_modules, of the version pinned there. Take it out with "npm uninstall velspek" and run the kit with "npx velspek@latest".`;
}

// Whether the absolute path `place` is below the folder `top`.
function isInside(top, place) {
  const inside = relative(top, place);
  return inside !== '' && !isAbsolute(inside) && inside.split(sep)[0] !== '..';
}

// Whether version `a` is newer than version `b`, both 'major.minor.patch'.
const newer = (a, b) => a.localeCompare(b, 'en', { numeric: true }) > 0;

// The record of an earlier install, or null. It names the files a run may overwrite or remove, so one that is not what `install` writes stops the run,
// and so does the record of a newer velspek: an older kit would take back what the newer one installed, unless `force` says to go back.
function readManifest(root, force = false) {
  const text = readText(join(root, MANIFEST));
  if (text === null) return null;
  const damaged = (what) => new Error(`${MANIFEST} is damaged (${what}): restore it from version control and run the command again`);
  const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
  const isList = (rules) => Array.isArray(rules) && rules.every((rule) => typeof rule === 'string');
  const isRules = (rules) => isObject(rules) && isList(rules.allow) && isList(rules.deny);
  let manifest;
  try {
    manifest = JSON.parse(text);
  } catch {
    throw damaged('not valid JSON');
  }
  if (!isObject(manifest) || !isObject(manifest.files) || !isObject(manifest.settings)) throw damaged('not the record of an install');
  if (typeof manifest.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(manifest.version)) throw damaged('no version like 1.2.3');
  if (newer(manifest.version, VERSION) && !force) throw new Error(`${MANIFEST} was written by velspek ${manifest.version}, and this is ${VERSION}, which would take back what the newer one installed: run "npx velspek@latest", or add --force to go back to ${VERSION}`);
  if (!Array.isArray(manifest.tools) || manifest.tools.some((tool) => !TOOLS.includes(tool))) throw damaged(`tools are not of ${TOOLS.join(', ')}; a newer velspek may have written it`);
  if (manifest.memory !== undefined && !MEMORY.includes(manifest.memory)) throw damaged(`memory is not ${MEMORY.join(' or ')}; a newer velspek may have written it`);
  if (!isRules(manifest.settings)) throw damaged('settings do not list the allow and deny rules');
  if (manifest.pending !== undefined && !isRules(manifest.pending)) throw damaged('pending does not list the allow and deny rules');
  for (const [path, installed] of Object.entries(manifest.files)) {
    if (!isInside(root, resolve(root, path))) throw damaged(`'${path}' is not a file of this project`);
    if (typeof installed !== 'string') throw damaged(`'${path}' has no checksum`);
  }
  return manifest;
}

// What a path leads to, or null when nothing is there, also with a file on the way where a folder should be.
function statOf(path) {
  try {
    return statSync(path);
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
    throw error;
  }
}

// Where a path of the project is on disk, every symbolic link on the way followed: a path that is not there yet lands where its deepest existing part leads.
// A skill folder that links to the folder of another agent makes two paths of one file. A link to something inside the project that is not there is followed
// too, and a write creates it: git keeps no empty folder, so the folder such a link names is gone after an uninstall or in a fresh clone.
function physical(root, path) {
  const parts = path.split('/');
  let depth = 0;
  while (depth < parts.length) {
    const at = join(root, ...parts.slice(0, depth + 1));
    if (!lstatSync(at, { throwIfNoEntry: false })) break;
    const stat = statOf(at);
    if (!stat) {
      const top = realpathSync(root);
      const target = resolve(realpathSync(dirname(at)), readlinkSync(at));
      if (!isInside(top, target)) throw new Error(`${parts.slice(0, depth + 1).join('/')} is a symbolic link that leads nowhere, on the way to ${path}: fix or remove it and run the command again`);
      return physical(top, [...relative(top, target).split(sep), ...parts.slice(depth + 1)].join('/'));
    }
    depth += 1;
    if (!stat.isDirectory()) break;
  }
  return join(realpathSync(join(root, ...parts.slice(0, depth))), ...parts.slice(depth));
}

// The kit writes and removes files only inside the project, also where a symbolic link would take it elsewhere.
function assertInside(top, path, place) {
  if (!isInside(top, place)) throw new Error(`${path} leads out of the project through a symbolic link, to ${place}: the kit writes and removes files only inside the project; remove the link or point it inside the project and run the command again`);
}

// A write needs every folder on the way to its file to be a folder, or absent.
function assertFolders(top, path, place) {
  const parts = relative(top, place).split(sep);
  for (let depth = 1; depth < parts.length; depth += 1) {
    const folder = parts.slice(0, depth);
    const stat = statOf(join(top, ...folder));
    if (stat && !stat.isDirectory()) throw new Error(`${folder.join('/')} is a file, and the kit needs a folder there for ${path}: move it away and run the command again`);
  }
}

// Collects the changes of a run and the lines of its report; nothing is written before `apply`, which first checks that every write can land.
// A run that fails while writing is completed by running the command again: each file is compared with the kit anew.
function output(root, dryRun) {
  const actions = [];
  return {
    report: [],
    note(what, text) {
      this.report.push(`${what.padEnd(8)} ${text}`);
    },
    // A write with no `what` is not a line of the report.
    write(path, text, what) {
      actions.push({ path, text });
      if (what) this.note(what, path);
    },
    remove(path) {
      actions.push({ path, text: null });
      this.note('removed', path);
    },
    apply() {
      const top = realpathSync(root);
      // A write goes to the file a link leads to. A removal takes the entry itself, so a link in place of a file goes like the file it leads to.
      const steps = actions.map(({ path, text }) => {
        const place = physical(root, path);
        assertInside(top, path, place);
        if (text === null) return { text, place: join(physical(root, dirname(path)), basename(path)) };
        assertFolders(top, path, place);
        return { text, place };
      });
      if (dryRun) return;
      const done = new Map();
      for (const { text, place } of steps) {
        // Two paths of one file write it once and remove it once.
        if (done.get(place) === text) continue;
        done.set(place, text);
        if (text !== null) {
          mkdirSync(dirname(place), { recursive: true });
          writeFileSync(place, text);
          continue;
        }
        // The folders left empty go too. A folder that is a symbolic link is the project's: it is on no physical path, and stays.
        unlinkSync(place);
        for (let dir = dirname(place); dir !== top && readdirSync(dir).length === 0; dir = dirname(dir)) rmdirSync(dir);
      }
    },
  };
}

// The kit's block in the text of an AGENTS.md, or null. Markers other than one start above one end stop the run: replacing between them would take the project's own text along.
function findBlock(agents) {
  const [starts, ends] = [START, END].map((marker) => agents.split(marker).length - 1);
  if (!starts && !ends) return null;
  const block = BLOCK.exec(agents);
  if (starts !== 1 || ends !== 1 || !block) throw new Error(`AGENTS.md has damaged velspek markers (${starts} start, ${ends} end): restore the one '<!-- velspek:start … -->' above and the one '<!-- velspek:end -->' below the kit's rules and run the command again`);
  return block[0];
}

// The text of AGENTS.md after the run, with the kit's block in it.
function syncAgents(root, out) {
  const kit = template('AGENTS.md');
  const block = findBlock(kit);
  const current = readText(join(root, 'AGENTS.md'));
  if (current === null) {
    out.write('AGENTS.md', kit, 'added');
    return kit;
  }
  const installed = findBlock(current);
  if (installed !== null) {
    if (lf(installed) === block) return current;
    const text = current.replace(BLOCK, () => withEndingsOf(current, block));
    out.write('AGENTS.md', text, 'updated');
    return text;
  }
  // After an uninstall the section 9 the project filled is still there, and the block goes back above it.
  const sections = current.match(SECTION_9)?.length ?? 0;
  if (sections > 1) throw new Error("AGENTS.md has two sections '## 9. Project-specific' and no velspek block: keep one and run the command again");
  if (sections === 1) {
    const text = current.replace(SECTION_9, (heading) => `${withEndingsOf(current, `${block}\n\n`)}${heading}`);
    out.write('AGENTS.md', text, 'updated');
    out.note('note', 'AGENTS.md had no velspek block: the block was put before the section 9 it has');
    return text;
  }
  const text = `${current.trimEnd()}${withEndingsOf(current, `\n\n${kit.slice(kit.indexOf(block))}`)}`;
  out.write('AGENTS.md', text, 'updated');
  out.note('note', 'AGENTS.md had no velspek block: the block and section 9 were appended to it');
  return text;
}

// What a person should know about the AGENTS.md a run leaves: when it brings the kit to a newer version (`upgrade`), the skills of 0.2.0 still named
// in the project's text, which wins over the block; a project that names a `/spec` of its own is so told once and not on every run;
// and, with Codex among the agents, a size past what it reads by default (`project_doc_max_bytes`, for all the AGENTS.md files it loads together);
// it leaves out the end, where section 9 is.
function reviewAgents(text, tools, upgrade, out) {
  const legacy = upgrade ? [...new Set([...lf(text).replace(BLOCK, '').matchAll(LEGACY)].map((match) => match[1]))] : [];
  if (legacy.length) {
    out.note('note', `AGENTS.md names ${legacy.join(', ')} outside the kit's block, the skills of 0.2.0, now ${legacy.map((name) => name.replace(/\w+$/, 'vel-$&')).join(', ')}: an agent follows the project's text over the block, so change the lines that mean these skills by hand`);
  }
  const size = Buffer.byteLength(text);
  if (tools.includes('codex') && size > CODEX_LIMIT) {
    out.note('warning', `AGENTS.md is ${(size / 1024).toFixed(1)} KiB, and Codex reads only the first ${CODEX_LIMIT / 1024} KiB of AGENTS.md files by default: it leaves out the end of this one, section 9 included. Shorten the project's text, or raise project_doc_max_bytes in the config of Codex`);
  }
}

// The kit's permission rules merged into the settings. `added` are the rules an earlier run recorded as the kit's: only those are taken out later.
// Returns the rules to record now, the ones a person took out, the ones this run adds to the file or takes out of it, and the new text of the file:
// null when it stays as it is, '' when it goes. A recorded rule that is missing from the file was taken out by a person and is not added again,
// unless `force` says so, or an earlier run stopped while it was changing that rule (`pending`). A file that is missing as a whole, as in a clone
// of a project that ignores .claude, is written again like any other file of the kit. With `wanted` false the recorded rules are taken out.
function syncSettings(root, added = { allow: [], deny: [] }, { wanted = true, force = false, pending = { allow: [], deny: [] } } = {}) {
  const unchanged = { rules: { allow: [], deny: [] }, declined: [], text: null };
  // Without Claude Code a file the kit added nothing to is not read: it may be anything, or unreadable.
  if (!wanted && added.allow.length + added.deny.length === 0) return unchanged;
  const text = readText(join(root, SETTINGS));
  if (!wanted && text === null) return unchanged;
  const kit = wanted ? JSON.parse(template('claude/settings.json')).permissions : { allow: [], deny: [] };
  let settings;
  try {
    settings = text === null ? {} : JSON.parse(text);
  } catch {
    throw new Error(`${SETTINGS} is not valid JSON: fix it and run the command again`);
  }
  const permissions = { ...settings.permissions };
  const mine = { allow: [], deny: [] };
  const changing = { allow: [], deny: [] };
  const declined = [];
  for (const kind of ['allow', 'deny']) {
    const leaves = (rule) => added[kind].includes(rule) && !kit[kind].includes(rule);
    const rules = (permissions[kind] ?? []).filter((rule) => !leaves(rule));
    changing[kind].push(...(permissions[kind] ?? []).filter(leaves));
    for (const rule of kit[kind]) {
      const recorded = added[kind].includes(rule);
      if (rules.includes(rule)) {
        if (recorded) mine[kind].push(rule);
      } else if (recorded && text !== null && !force && !pending[kind].includes(rule)) {
        mine[kind].push(rule);
        declined.push(rule);
      } else {
        rules.push(rule);
        mine[kind].push(rule);
        changing[kind].push(rule);
      }
    }
    if (rules.length || permissions[kind]) permissions[kind] = rules;
  }
  if (!changing.allow.length && !changing.deny.length) return { rules: mine, declined, text: null };
  const rest = { ...settings, permissions };
  const empty = Object.keys(rest).length === 1 && Object.values(permissions).every((rules) => rules.length === 0);
  return { rules: mine, declined, changing, text: !wanted && empty ? '' : `${JSON.stringify(rest, null, 2)}\n`, existed: text !== null };
}

// The settings file as `syncSettings` leaves it: written, removed, or as it was.
function writeSettings(out, { text, existed }) {
  if (text === '') out.remove(SETTINGS);
  else if (text !== null) out.write(SETTINGS, text, existed ? 'updated' : 'added');
}

// The missing lines go above the project's own: the last matching line of a .gitignore decides, so the project's rules and exceptions keep their effect.
function syncGitignore(root, out) {
  const wanted = template('gitignore').split('\n').filter(Boolean);
  const current = readText(join(root, '.gitignore'));
  if (current === null) return out.write('.gitignore', `${wanted.join('\n')}\n`, 'added');
  const present = new Set(current.split('\n').map((line) => line.trim()));
  const missing = wanted.filter((line) => !present.has(line));
  if (missing.length) out.write('.gitignore', `${withEndingsOf(current, `${missing.join('\n')}\n`)}${current}`, 'updated');
}

// Removes the recorded kit files of `recorded`, as [path, checksum]; one changed locally stays, with `why` in the report. So do the files next to
// a SKILL.md that stays: without the policy of Codex next to it, a skill would become one that Codex runs on its own.
function removeRecorded(root, out, recorded, force, why) {
  const current = new Map(recorded.map(([path]) => [path, readText(join(root, path))]));
  const changed = ([path, installed]) => current.get(path) !== null && !force && sha(current.get(path)) !== installed;
  const staying = recorded.filter((entry) => entry[0].endsWith('/SKILL.md') && changed(entry)).map(([path]) => dirname(path));
  for (const entry of recorded) {
    const [path] = entry;
    const skill = staying.find((dir) => path.startsWith(`${dir}/`) && path !== `${dir}/SKILL.md`);
    if (current.get(path) === null) continue;
    if (changed(entry)) out.note('kept', `${path} (${why})`);
    else if (skill) out.note('kept', `${path} (next to ${skill}/SKILL.md, which stays)`);
    else out.remove(path);
  }
}

// Whether the project has memory records, or anything else next to the file that keeps them out of git.
const hasRecords = (root) => Boolean(statOf(join(root, RECORDS))?.isDirectory()) && readdirSync(join(root, RECORDS)).some((name) => name !== '.gitignore');

const git = (root, ...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 });

// How git treats the records of this folder, as git itself says: `rule`, the file whose rule leaves out a new record, or null when git would take it;
// and of the records that are there, how many it has already (`tracked`), how many it would take (`open`) and how many it leaves out (`hidden`),
// since a rule or an exception may be for some names only.
// Without git or a repository the kit's own files answer.
function recordsInGit(root) {
  const count = (...options) => git(root, 'ls-files', '-z', ...options, '--', RECORDS).split('\0').filter((path) => path.endsWith('.md')).length;
  const sample = `${RECORDS}/2026-01-01-0000-record.md`;
  try {
    const state = { rule: null, tracked: count(), open: count('--others', '--exclude-standard'), hidden: count('--others', '--ignored', '--exclude-standard') };
    try {
      git(root, 'check-ignore', '-q', sample);
    } catch (error) {
      if (error.status === 1) return state;
      throw error;
    }
    // <file>:<line>:<rule>, a tab and the path
    return { ...state, rule: git(root, 'check-ignore', '-v', sample).replace(/:\d+:[^\t]*\t[\s\S]*$/, '') };
  } catch {
    return { rule: [...GUARDS].find(([path, text]) => lf(readText(join(root, path)) ?? '') === text)?.[0] ?? null, tracked: 0, open: 0, hidden: 0 };
  }
}

// Whether the guard of this machine keeps the records out by itself, as it has to on a branch without the committed one.
// Git takes a space before a rule as a part of it, and leaves out the ones after it.
function guardHolds(root) {
  const lines = lf(readText(join(root, GUARD)) ?? '').split('\n').map((line) => line.trimEnd());
  return lines.includes('*') && !lines.some((line) => line.startsWith('!'));
}

// Says when git treats the records of this folder otherwise than the mode does, whatever the reason: a file changed by hand, a rule of the project,
// records that were committed before, or records kept private here from the time before the project went over to a shared memory.
// `remedy` ends the warnings of a personal memory that the guard of this machine would answer.
function reviewMemory(root, memory, out, { opened = false, remedy = '' } = {}) {
  if (!isInside(realpathSync(root), physical(root, RECORDS))) {
    out.note('warning', `${RECORDS} leads out of the project through a symbolic link, so its records are not read: put a folder there`);
    return;
  }
  const { rule, tracked, open, hidden } = recordsInGit(root);
  if (memory === 'personal') {
    const line = `put the line * into ${GUARD}, with no exceptions${remedy}`;
    if (!rule || open) out.note('warning', `git does not leave out ${rule ? `${open} of the records` : 'the records'} in ${RECORDS}, though the memory is personal, so they may get into a commit: ${line}`);
    else if (!guardHolds(root)) out.note('warning', `${GUARD} does not keep the records out of git by itself, and on a branch without ${[...GUARDS.keys()][0]} they may get into a commit: ${line}`);
    if (tracked) out.note('warning', `git has ${tracked} of the records in ${RECORDS} already, though the memory is personal: "git rm --cached '${RECORDS}/*.md'" takes them out of the next commit and leaves the files; the commits before keep them`);
  } else if (rule) {
    out.note('warning', `the memory is shared, but ${rule} keeps the records of this folder out of git: ${rule.endsWith(GUARD) ? 'when others may read them, run "npx velspek update --memory shared", or change that file if it is your own' : 'change the rule there if they are to be committed'}`);
  } else if (hidden) {
    out.note('warning', `the memory is shared, but git leaves out ${hidden} of the records in ${RECORDS} by a rule for some names ("git check-ignore -v <path>" says which): change it if they are to be committed`);
  } else if (opened) out.note('note', `the memory is shared: the records in ${RECORDS} are no longer kept out of git; read them before you commit them`);
}

// What a person should know when the memory of a project becomes personal.
function noteMemory(memory, before, out) {
  if (memory === 'shared' || memory === before) return;
  out.note('note', `the memory is personal: git is told to leave out the records in ${RECORDS}, so a new clone or worktree does not have them; "npx velspek update --memory shared" changes that`);
}

// `init` and `update`: writes the kit's files, keeps the ones changed locally, and records what it installed.
export function install(root, { dryRun = false, force = false, tools: chosen, memory: mode } = {}) {
  const old = readManifest(root, force);
  const tools = chosen ?? old?.tools ?? DEFAULT_TOOLS;
  const memory = mode ?? old?.memory ?? MEMORY[0];
  const out = output(root, dryRun);
  // A link of the records that leads nowhere stops the run here, before anything is written.
  physical(root, RECORDS);
  const manifest = { version: VERSION, tools, memory, files: {}, settings: { allow: [], deny: [] } };
  const files = payload(tools, memory);
  // The recorded checksums by the place of the file on disk: a file the kit wrote is the kit's by whichever path this run reaches it.
  const recorded = new Map(Object.entries(old?.files ?? {}).map(([path, installed]) => [physical(root, path), installed]));
  // A SKILL.md of the same name that the kit did not write is the project's own skill: it stays, and nothing goes next to it,
  // since a file such as the policy of Codex would change how an agent runs it.
  for (const path of [...files.keys()].filter((path) => path.endsWith('/SKILL.md'))) {
    const current = readText(join(root, path));
    if (current === null || force || lf(current) === files.get(path) || recorded.has(physical(root, path))) continue;
    for (const other of [...files.keys()]) if (other.startsWith(`${dirname(path)}/`) && other !== path) files.delete(other);
  }
  const others = [];
  for (const [path, text] of files) {
    const current = readText(join(root, path));
    const installed = recorded.get(physical(root, path));
    if (current !== null && lf(current) === text) {
      manifest.files[path] = sha(text);
    } else if (current === null || force || sha(current) === installed) {
      out.write(path, text, current === null ? 'added' : 'updated');
      manifest.files[path] = sha(text);
    } else {
      out.note('kept', `${path} (${installed ? 'changed locally' : 'not written by the kit'}; --force overwrites it)`);
      if (installed) manifest.files[path] = installed;
      if (path.endsWith('.mjs')) others.push(path);
    }
  }
  if (others.length) out.note('warning', `the kit's scripts work together, and ${others.join(', ')} is not the one of ${VERSION}: the check may pass over the memory records, or a script may not start; bring the change into the kit's file, or run the command again with --force`);
  // A recorded file that no agent needs any more stays when it is one of the files the run keeps, reached through a folder that links to another.
  const stale = Object.entries(old?.files ?? {}).filter(([path]) => !files.has(path));
  // The guard of this machine is left by an uninstall, and stays when others made the memory shared: the records here were written as personal.
  // It goes when the person here says shared, recorded or not.
  const guard = readText(join(root, GUARD));
  if (memory === 'shared' && mode && !old?.files[GUARD] && guard !== null && lf(guard) === GUARDS.get(GUARD)) stale.push([GUARD, sha(guard)]);
  const kept = new Set(stale.length ? [...files.keys()].map((path) => physical(root, path)) : []);
  removeRecorded(root, out, stale.filter(([path]) => !kept.has(physical(root, path))), force, 'no longer in the kit, changed locally');
  noteMemory(memory, old?.memory, out);
  reviewAgents(syncAgents(root, out), tools, old !== null && newer(VERSION, old.version), out);
  const settings = syncSettings(root, old?.settings, { wanted: tools.some((tool) => ADAPTERS[tool].settings), force, pending: old?.pending });
  manifest.settings = settings.rules;
  if (settings.declined.length) {
    const rules = settings.declined.length > 5 ? `${settings.declined.length} of the kit's rules` : `the kit's ${settings.declined.join(', ')}`;
    out.note('kept', `${SETTINGS} without ${rules}, taken out after the kit added them; --force adds them again`);
  }
  // Before the settings are written the record holds the rules of both sides of the change, and under `pending` the ones that change: a run that stops
  // around the settings leaves the next one knowing which rules are the kit's, and which are missing because of that run and not of a person.
  const record = (fields) => `${JSON.stringify({ ...manifest, ...fields }, null, 2)}\n`;
  if (settings.text !== null) {
    const both = (kind) => [...new Set([...(old?.settings[kind] ?? []), ...settings.rules[kind]])];
    out.write(MANIFEST, record({ settings: { allow: both('allow'), deny: both('deny') }, pending: settings.changing }));
  }
  writeSettings(out, settings);
  syncGitignore(root, out);
  const next = record();
  const previous = readText(join(root, MANIFEST));
  const changed = previous === null || lf(previous) !== next;
  if (changed || settings.text !== null) out.write(MANIFEST, next, changed ? (old ? 'updated' : 'added') : undefined);
  out.apply();
  // Asked of git once the files are in place; a dry run has put none there.
  if (!dryRun) reviewMemory(root, memory, out, { opened: stale.some(([path]) => path === GUARD), remedy: ', or run the command again with --force' });
  return out.report;
}

// Removes what `install` recorded; the project's own files, section 9 of AGENTS.md and .gitignore stay.
// An AGENTS.md left with nothing but the empty section 9 of the kit goes as a whole.
export function uninstall(root, { dryRun = false, force = false } = {}) {
  const old = readManifest(root, force);
  if (!old) throw new Error(`no ${MANIFEST} in ${root}: the kit is not installed there`);
  const out = output(root, dryRun);
  // Without the kit the personal records stay personal: the guard of this machine goes only when there are none, and a clone that had none yet gets it.
  const guarded = old.memory === 'personal' && hasRecords(root);
  if (guarded && readText(join(root, GUARD)) === null) out.write(GUARD, GUARDS.get(GUARD), 'added');
  if (guarded) out.note('kept', `the memory records in ${RECORDS}, and ${GUARD}, so that git goes on leaving them out`);
  if (statOf(join(root, IMPORT))?.isDirectory()) out.note('kept', `${IMPORT}, which /vel-remember all made and which may hold the text of your chats: delete it when you do not need it`);
  removeRecorded(root, out, Object.entries(old.files).filter(([path]) => !(guarded && path === GUARD)), force, 'changed locally; --force removes it');
  const agents = readText(join(root, 'AGENTS.md'));
  if (agents !== null && findBlock(agents) !== null) {
    const rest = agents.replace(BLOCK_AND_GAP, '');
    if (lf(rest) === template('AGENTS.md').replace(BLOCK_AND_GAP, '')) out.remove('AGENTS.md');
    else out.write('AGENTS.md', rest, 'updated');
  }
  writeSettings(out, syncSettings(root, old.settings, { wanted: false }));
  out.remove(MANIFEST);
  out.apply();
  if (guarded && !dryRun) reviewMemory(root, 'personal', out);
  return out.report;
}

async function main(argv) {
  const options = { dryRun: false, force: false };
  const words = [];
  let list;
  let mode;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') return console.log(USAGE);
    if (arg === '--version') return console.log(VERSION);
    if (arg === '--dry-run') options.dryRun = true;
    else if (arg === '--force') options.force = true;
    // --only is the name the option had while it took one tool.
    else if (arg === '--tools' || arg === '--only') list = argv[(index += 1)] ?? '';
    else if (arg === '--memory') mode = argv[(index += 1)] ?? '';
    else if (arg.startsWith('-')) throw new Error(`unknown option ${arg}`);
    else words.push(arg);
  }
  const [command, directory = '.'] = words;
  const root = resolve(directory);
  if (!['init', 'update', 'uninstall'].includes(command) || words.length > 2) throw new Error(`expected one command: init, update or uninstall\n\n${USAGE}`);
  if (list !== undefined && command === 'uninstall') throw new Error('uninstall removes the whole kit and takes no --tools; to drop an agent, run "npx velspek update --tools <the agents to keep>"');
  if (mode !== undefined && command === 'uninstall') throw new Error('uninstall leaves the memory records as they are and takes no --memory');
  if (list !== undefined) options.tools = parseTools(list);
  if (mode !== undefined) options.memory = parseMemory(mode);
  if (!existsSync(root)) throw new Error(`no directory ${root}`);
  if (command === 'update' && !readManifest(root, options.force)) throw new Error(`no ${MANIFEST} in ${root}: run "npx velspek init" first`);
  // A first install needs a person's choice of agents: asked in a terminal, named with --tools without one. A repeated init keeps the recorded ones.
  if (command === 'init' && !options.tools && process.stdin.isTTY && process.stdout.isTTY) {
    options.tools = await askTools(readManifest(root, options.force)?.tools ?? detectTools(root));
    console.log();
  } else if (command === 'init' && !options.tools && !readManifest(root, options.force)) {
    const marked = detectTools(root);
    throw new Error(`init asks which agents to install the skills for, and there is no terminal to ask in; nothing was installed.\nName them with --tools, by name or number, or all:\n\n${agentRows(marked)}\n\n  npx velspek init --tools ${marked.join(',')}${marked === DEFAULT_TOOLS ? '' : '   (the agents marked: this project shows signs of them)'}`);
  }
  // The memory is asked about like the agents, and on an update once: a project of a version before the memory has no choice recorded.
  // With no terminal it is personal, which publishes nothing and can be changed at any time.
  if (command !== 'uninstall' && !options.memory && process.stdin.isTTY && process.stdout.isTTY) {
    const recorded = readManifest(root, options.force)?.memory;
    if (command === 'init' || !recorded) {
      options.memory = await askMemory(recorded);
      console.log();
    }
  }
  const warning = dependencyWarning(root);
  if (warning) console.error(`velspek: ${warning}\n`);
  const report = command === 'uninstall' ? uninstall(root, options) : install(root, options);
  for (const line of report) console.log(line);
  const done = { init: 'installed', update: 'updated', uninstall: 'removed' }[command];
  console.log(report.length ? `\nvelspek ${VERSION}: ${options.dryRun ? 'dry run, nothing written' : done}` : `velspek ${VERSION}: already up to date`);
  if (command === 'uninstall' || options.dryRun) return;
  if (command === 'init' && report.length) {
    const manifest = readManifest(root);
    const adapters = manifest.tools.map((tool) => ADAPTERS[tool]);
    // A vel-spec of the project's own that the kit kept is not the kit's skill: the step names only the agents that have the kit's.
    const spec = adapters.filter(({ skills }) => manifest.files[`${skills}/vel-spec/SKILL.md`]);
    const calls = [...new Set(spec.map(({ call }) => call))].map((call) => `${call}vel-spec <TICKET> in ${spec.filter((adapter) => adapter.call === call).map(({ label }) => label).join(', ')}`);
    const steps = ['Fill section 9 of AGENTS.md: chat language, stack, commands, ticket key, branches.'];
    steps.push(...adapters.flatMap(({ next }) => next ?? []));
    steps.push('Open a new agent session and check that AGENTS.md is loaded (docs/specs/_tools/README.md, "AGENTS.md").');
    if (calls.length) steps.push(`Write the first spec: ${calls.join('; ')}.`);
    console.log(`\nNext:\n${steps.map((step, index) => `  ${index + 1}. ${step}`).join('\n')}`);
  }
  const problems = check(root);
  if (problems.length) {
    console.log(`\nThe check the skills run, node docs/specs/_tools/check.mjs, reports ${problems.length} problem(s) in this project:\n${problems.map((problem) => `  ${problem}`).join('\n')}`);
    console.log('It reads the documents under docs/specs, docs/adr, docs/investigations and docs/memory/sessions as specs, ADRs, investigations and memory records (docs/specs/_tools/README.md, "Check"). Nothing was changed in them.');
    if (command === 'update') console.log('A newer version of the kit may check what an older one passed over.');
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(`velspek: ${error.message}`);
    process.exit(1);
  });
}
