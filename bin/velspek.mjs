#!/usr/bin/env node
// velspek: installs, updates and removes the spec-driven development kit in a repository.

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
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
// Sections 0–8 of AGENTS.md live between the two markers; everything outside them belongs to the project.
const START = /<!-- velspek:start[^>]*-->/;
const END = /<!-- velspek:end -->/;
const BLOCK = new RegExp(`${START.source}[\\s\\S]*${END.source}`);
const BLOCK_AND_GAP = new RegExp(`${BLOCK.source}(\\r?\\n)*`);
const SECTION_9 = /^## 9\. Project-specific[ \t]*\r?$/gm;
const USAGE = `velspek ${VERSION}: a spec-driven development kit for AI coding agents

Usage: npx velspek <command> [directory] [options]

  init        install the kit into the directory (default: the current one)
  update      bring an installed kit to this version
  uninstall   remove the kit; specs, ADRs and investigations stay

  --dry-run            show what would change, write nothing
  --force              overwrite or remove kit files that were changed locally
  --tools <list>       init, update: the agents to install the skills for, of ${TOOLS.join(', ')}, or all;
                       without it init asks in a terminal and stops without one,
                       and update keeps the agents installed`;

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
function payload(tools) {
  const files = new Map(walk(join(TEMPLATE, 'docs')).sort().map((path) => [`docs/${path}`, template(`docs/${path}`)]));
  const folders = [...new Set(tools.map((tool) => ADAPTERS[tool].skills))];
  for (const name of walk(join(TEMPLATE, 'skills')).sort().map((path) => dirname(path))) {
    const copy = { 'SKILL.md': template(`skills/${name}/SKILL.md`), ...SKILL_FILES };
    for (const folder of folders) for (const [path, text] of Object.entries(copy)) files.set(`${folder}/${name}/${path}`, text);
  }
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

// Asks which agents to install the skills for, with `marked` as the answer to an empty line, until the answer names agents.
export async function askTools(marked, input = process.stdin, output = process.stdout) {
  const question = 'Numbers or names separated by commas, "all", or Enter for the marked ones: ';
  output.write(`Which agents should the kit install its skills for?\n\n${agentRows(marked)}\n\n${question}`);
  const lines = createInterface({ input });
  try {
    for await (const line of lines) {
      try {
        return parseTools(line.trim() || marked.join(','));
      } catch (error) {
        output.write(`${error.message}\n${question}`);
      }
    }
  } finally {
    lines.close();
  }
  throw new Error('no answer to the question: nothing was installed; "--tools <list>" names the agents without asking');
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

// The record of an earlier install, or null. It names the files a run may overwrite or remove, so one that is not what `install` writes stops the run.
function readManifest(root) {
  const text = readText(join(root, MANIFEST));
  if (text === null) return null;
  const damaged = (what) => new Error(`${MANIFEST} is damaged (${what}): restore it from version control and run the command again`);
  const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
  const isRules = (rules) => Array.isArray(rules) && rules.every((rule) => typeof rule === 'string');
  let manifest;
  try {
    manifest = JSON.parse(text);
  } catch {
    throw damaged('not valid JSON');
  }
  if (!isObject(manifest) || !isObject(manifest.files) || !isObject(manifest.settings)) throw damaged('not the record of an install');
  if (!Array.isArray(manifest.tools) || manifest.tools.some((tool) => !TOOLS.includes(tool))) throw damaged(`tools are not of ${TOOLS.join(', ')}; a newer velspek may have written it`);
  if (!isRules(manifest.settings.allow) || !isRules(manifest.settings.deny)) throw damaged('settings do not list the allow and deny rules');
  for (const [path, installed] of Object.entries(manifest.files)) {
    const inside = relative(root, resolve(root, path));
    if (inside === '' || isAbsolute(inside) || inside.split(sep)[0] === '..') throw damaged(`'${path}' is not a file of this project`);
    if (typeof installed !== 'string') throw damaged(`'${path}' has no checksum`);
  }
  return manifest;
}

// A write needs every folder on the way to its file to be a folder, or absent.
function assertFolders(root, path) {
  const parts = path.split('/');
  for (let depth = 1; depth < parts.length; depth += 1) {
    const folder = parts.slice(0, depth).join('/');
    const stat = statSync(join(root, folder), { throwIfNoEntry: false });
    if (stat && !stat.isDirectory()) throw new Error(`${folder} is a file, and the kit needs a folder there for ${path}: move it away and run the command again`);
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
    write(path, text, what) {
      actions.push({ path, text });
      this.note(what, path);
    },
    remove(path) {
      actions.push({ path, text: null });
      this.note('removed', path);
    },
    apply() {
      for (const { path, text } of actions) if (text !== null) assertFolders(root, path);
      if (dryRun) return;
      for (const { path, text } of actions) {
        const file = join(root, path);
        if (text !== null) {
          mkdirSync(dirname(file), { recursive: true });
          writeFileSync(file, text);
          continue;
        }
        rmSync(file);
        for (let dir = dirname(file); dir !== root && readdirSync(dir).length === 0; dir = dirname(dir)) rmdirSync(dir);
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

function syncAgents(root, out) {
  const kit = template('AGENTS.md');
  const block = findBlock(kit);
  const current = readText(join(root, 'AGENTS.md'));
  if (current === null) return out.write('AGENTS.md', kit, 'added');
  const installed = findBlock(current);
  if (installed !== null) {
    if (lf(installed) !== block) out.write('AGENTS.md', current.replace(BLOCK, () => withEndingsOf(current, block)), 'updated');
    return;
  }
  // After an uninstall the section 9 the project filled is still there, and the block goes back above it.
  const sections = current.match(SECTION_9)?.length ?? 0;
  if (sections > 1) throw new Error("AGENTS.md has two sections '## 9. Project-specific' and no velspek block: keep one and run the command again");
  if (sections === 1) {
    out.write('AGENTS.md', current.replace(SECTION_9, (heading) => `${withEndingsOf(current, `${block}\n\n`)}${heading}`), 'updated');
    out.note('note', 'AGENTS.md had no velspek block: the block was put before the section 9 it has');
    return;
  }
  out.write('AGENTS.md', `${current.trimEnd()}${withEndingsOf(current, `\n\n${kit.slice(kit.indexOf(block))}`)}`, 'updated');
  out.note('note', 'AGENTS.md had no velspek block: the block and section 9 were appended to it');
}

// Adds the kit's permission rules to the settings and returns the ones it added, so that only those are removed later.
// With `wanted` false it removes the rules added earlier, and leaves alone a file it added nothing to.
function syncSettings(root, out, added = { allow: [], deny: [] }, wanted = true) {
  // Without Claude Code a file the kit added nothing to is not read: it may be anything, or unreadable.
  if (!wanted && added.allow.length + added.deny.length === 0) return { allow: [], deny: [] };
  const text = readText(join(root, SETTINGS));
  if (!wanted && text === null) return { allow: [], deny: [] };
  const kit = wanted ? JSON.parse(template('claude/settings.json')).permissions : { allow: [], deny: [] };
  let settings;
  try {
    settings = text === null ? {} : JSON.parse(text);
  } catch {
    throw new Error(`${SETTINGS} is not valid JSON: fix it and run the command again`);
  }
  const permissions = { ...settings.permissions };
  const mine = { allow: [], deny: [] };
  let changed = text === null;
  for (const kind of ['allow', 'deny']) {
    const rules = (permissions[kind] ?? []).filter((rule) => !added[kind].includes(rule) || kit[kind].includes(rule));
    changed ||= rules.length !== (permissions[kind] ?? []).length;
    for (const rule of kit[kind]) {
      if (!rules.includes(rule)) {
        rules.push(rule);
        mine[kind].push(rule);
        changed = true;
      } else if (added[kind].includes(rule)) {
        mine[kind].push(rule);
      }
    }
    if (rules.length || permissions[kind]) permissions[kind] = rules;
  }
  if (!changed) return mine;
  const rest = { ...settings, permissions };
  const empty = Object.keys(rest).length === 1 && Object.values(permissions).every((rules) => rules.length === 0);
  if (!wanted && empty) out.remove(SETTINGS);
  else out.write(SETTINGS, `${JSON.stringify(rest, null, 2)}\n`, text === null ? 'added' : 'updated');
  return mine;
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

// `init` and `update`: writes the kit's files, keeps the ones changed locally, and records what it installed.
export function install(root, { dryRun = false, force = false, tools: chosen } = {}) {
  const old = readManifest(root);
  const tools = chosen ?? old?.tools ?? DEFAULT_TOOLS;
  const out = output(root, dryRun);
  const manifest = { version: VERSION, tools, files: {}, settings: { allow: [], deny: [] } };
  const files = payload(tools);
  // A SKILL.md of the same name that the kit did not write is the project's own skill: it stays, and nothing goes next to it,
  // since a file such as the policy of Codex would change how an agent runs it.
  for (const path of [...files.keys()].filter((path) => path.endsWith('/SKILL.md'))) {
    const current = readText(join(root, path));
    if (current === null || force || lf(current) === files.get(path) || old?.files[path] !== undefined) continue;
    for (const other of [...files.keys()]) if (other.startsWith(`${dirname(path)}/`) && other !== path) files.delete(other);
  }
  for (const [path, text] of files) {
    const current = readText(join(root, path));
    const installed = old?.files[path];
    if (current !== null && lf(current) === text) {
      manifest.files[path] = sha(text);
    } else if (current === null || force || sha(current) === installed) {
      out.write(path, text, current === null ? 'added' : 'updated');
      manifest.files[path] = sha(text);
    } else {
      out.note('kept', `${path} (${installed ? 'changed locally' : 'not written by the kit'}; --force overwrites it)`);
      if (installed) manifest.files[path] = installed;
    }
  }
  removeRecorded(root, out, Object.entries(old?.files ?? {}).filter(([path]) => !files.has(path)), force, 'no longer in the kit, changed locally');
  syncAgents(root, out);
  manifest.settings = syncSettings(root, out, old?.settings, tools.some((tool) => ADAPTERS[tool].settings));
  syncGitignore(root, out);
  const next = `${JSON.stringify(manifest, null, 2)}\n`;
  const recorded = readText(join(root, MANIFEST));
  if (recorded === null || lf(recorded) !== next) out.write(MANIFEST, next, old ? 'updated' : 'added');
  out.apply();
  return out.report;
}

// Removes what `install` recorded; the project's own files, section 9 of AGENTS.md and .gitignore stay.
// An AGENTS.md left with nothing but the empty section 9 of the kit goes as a whole.
export function uninstall(root, { dryRun = false, force = false } = {}) {
  const old = readManifest(root);
  if (!old) throw new Error(`no ${MANIFEST} in ${root}: the kit is not installed there`);
  const out = output(root, dryRun);
  removeRecorded(root, out, Object.entries(old.files), force, 'changed locally; --force removes it');
  const agents = readText(join(root, 'AGENTS.md'));
  if (agents !== null && findBlock(agents) !== null) {
    const rest = agents.replace(BLOCK_AND_GAP, '');
    if (lf(rest) === template('AGENTS.md').replace(BLOCK_AND_GAP, '')) out.remove('AGENTS.md');
    else out.write('AGENTS.md', rest, 'updated');
  }
  syncSettings(root, out, old.settings, false);
  out.remove(MANIFEST);
  out.apply();
  return out.report;
}

async function main(argv) {
  const options = { dryRun: false, force: false };
  const words = [];
  let list;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') return console.log(USAGE);
    if (arg === '--version') return console.log(VERSION);
    if (arg === '--dry-run') options.dryRun = true;
    else if (arg === '--force') options.force = true;
    // --only is the name the option had while it took one tool.
    else if (arg === '--tools' || arg === '--only') list = argv[(index += 1)] ?? '';
    else if (arg.startsWith('-')) throw new Error(`unknown option ${arg}`);
    else words.push(arg);
  }
  const [command, directory = '.'] = words;
  const root = resolve(directory);
  if (!['init', 'update', 'uninstall'].includes(command) || words.length > 2) throw new Error(`expected one command: init, update or uninstall\n\n${USAGE}`);
  if (list !== undefined && command === 'uninstall') throw new Error('uninstall removes the whole kit and takes no --tools; to drop an agent, run "npx velspek update --tools <the agents to keep>"');
  if (list !== undefined) options.tools = parseTools(list);
  if (!existsSync(root)) throw new Error(`no directory ${root}`);
  if (command === 'update' && !readManifest(root)) throw new Error(`no ${MANIFEST} in ${root}: run "npx velspek init" first`);
  // A first install needs a person's choice of agents: asked in a terminal, named with --tools without one. A repeated init keeps the recorded ones.
  if (command === 'init' && !options.tools && process.stdin.isTTY && process.stdout.isTTY) {
    options.tools = await askTools(readManifest(root)?.tools ?? detectTools(root));
    console.log();
  } else if (command === 'init' && !options.tools && !readManifest(root)) {
    const marked = detectTools(root);
    throw new Error(`init asks which agents to install the skills for, and there is no terminal to ask in; nothing was installed.\nName them with --tools, by name or number, or all:\n\n${agentRows(marked)}\n\n  npx velspek init --tools ${marked.join(',')}${marked === DEFAULT_TOOLS ? '' : '   (the agents marked: this project shows signs of them)'}`);
  }
  const warning = dependencyWarning(root);
  if (warning) console.error(`velspek: ${warning}\n`);
  const report = command === 'uninstall' ? uninstall(root, options) : install(root, options);
  for (const line of report) console.log(line);
  const done = { init: 'installed', update: 'updated', uninstall: 'removed' }[command];
  console.log(report.length ? `\nvelspek ${VERSION}: ${options.dryRun ? 'dry run, nothing written' : done}` : `velspek ${VERSION}: already up to date`);
  if (command !== 'init' || options.dryRun) return;
  if (report.length) {
    const manifest = readManifest(root);
    const adapters = manifest.tools.map((tool) => ADAPTERS[tool]);
    // A vel-spec of the project's own that the kit kept is not the kit's skill: the step names only the agents that have the kit's.
    const spec = adapters.filter(({ skills }) => manifest.files[`${skills}/vel-spec/SKILL.md`]);
    const calls = [...new Set(spec.map(({ call }) => call))].map((call) => `${call}vel-spec <TICKET> in ${spec.filter((adapter) => adapter.call === call).map(({ label }) => label).join(', ')}`);
    const steps = ['Fill section 9 of AGENTS.md: chat language, stack, commands, ticket key, branches.'];
    steps.push(...adapters.flatMap(({ next }) => next ?? []));
    steps.push('Open a new agent session and check that AGENTS.md is loaded (docs/specs/README.md, "Tooling").');
    if (calls.length) steps.push(`Write the first spec: ${calls.join('; ')}.`);
    console.log(`\nNext:\n${steps.map((step, index) => `  ${index + 1}. ${step}`).join('\n')}`);
  }
  const problems = check(root);
  if (problems.length) {
    console.log(`\nThe check the skills run, node docs/specs/_tools/check.mjs, reports ${problems.length} problem(s) in this project:\n${problems.map((problem) => `  ${problem}`).join('\n')}`);
    console.log('It reads the documents under docs/specs, docs/adr and docs/investigations as specs, ADRs and investigations (docs/specs/README.md, "Tooling"). Nothing was changed in them.');
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(`velspek: ${error.message}`);
    process.exit(1);
  });
}
