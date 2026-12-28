// Structural check of the specs, ADRs, investigations and memory records of a repository.
// Usage: node docs/specs/_tools/check.mjs [repository root] [--ticket <TICKET>]
// Prints every problem and exits with 1, or prints "ok". With --ticket only the spec of that ticket is checked.
// The rules are in docs/specs/_tools/README.md, "Check".

import { existsSync, realpathSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { checkFilled, checkFrontMatter, isDate, isDocument, names, read, readRecords, recordsFolderProblem, section, SESSION, text } from './documents.mjs';

const isFolder = (entry) => entry.isDirectory() && !entry.name.startsWith('_');

// The requirements a task names, `R1, R3` or a range such as `R1–R3`, one by one.
function namedRequirements(list) {
  return list.split(',').map((part) => part.trim()).flatMap((part) => {
    const [from, to] = (/^R(\d+)\s*[–-]\s*R(\d+)$/.exec(part) ?? []).slice(1).map(Number);
    return to >= from && to - from < 100 ? Array.from({ length: to - from + 1 }, (_, index) => `R${from + index}`) : [part];
  });
}

function checkSpec(doc, template, problems) {
  const say = (text) => problems.push(`${doc.path}: ${text}`);
  const { ticket, status } = doc.fields;
  if (!ticket || !basename(doc.path).startsWith(`${ticket}-`)) say(`the file name must be '${ticket || '<ticket>'}-<slug>.md'`);
  const approved = status === 'approved' || status === 'implemented';
  if (approved && !(doc.fields.approved_by && isDate(doc.fields.date))) say(`an ${status} spec needs approved_by and date (YYYY-MM-DD)`);
  if (approved) checkFilled(doc, template, problems);
  const requirements = section(doc, '## Requirements').flatMap((line) => /^- R(\d+)\./.exec(line)?.[1] ?? []).map(Number);
  if (requirements.some((number, index) => number !== index + 1)) say('the requirements must be R1, R2, … in order');
  if (approved && !requirements.length) say(`an ${status} spec needs requirements like '- R1. <statement>. Check: <observable result>.'`);
  const tasks = [];
  const sessions = [];
  for (const line of section(doc, '## Tasks')) {
    let match;
    if ((match = /^### S(\d+):/.exec(line))) {
      sessions.push({ number: Number(match[1]), tasks: [], check: [], checked: [] });
    } else if ((match = /^- \[([ x])\] T(\d+)\b(?: \(([^)]*)\))?/.exec(line))) {
      const task = { number: Number(match[2]), ticked: match[1] === 'x', requirements: match[3] === undefined ? [] : namedRequirements(match[3]) };
      tasks.push(task);
      if (sessions.length) sessions.at(-1).tasks.push(task);
      else say(`T${task.number} is in no session`);
    } else if (/^- \[.?\]/.test(line)) {
      say(`'${line}' is not a task like '- [ ] T1 (R1): <task>'`);
    } else if (sessions.length && (match = /^- Check:(.*)$/.exec(line))) {
      sessions.at(-1).check.push(match[1].trim());
    } else if (sessions.length && (match = /^- Checked:(.*)$/.exec(line))) {
      sessions.at(-1).checked.push(match[1].trim());
    }
  }
  if (tasks.some((task, index) => task.number !== index + 1)) say('the tasks must be T1, T2, … in order');
  if (sessions.some((session, index) => session.number !== index + 1)) say('the sessions must be S1, S2, … in order');
  for (const session of sessions) {
    const name = `S${session.number}`;
    if (!session.tasks.length) say(`${name} has no task`);
    if (session.check.length !== 1 || !session.check[0]) say(`${name} needs exactly one 'Check' line with text`);
    if (session.checked.length !== 1) say(`${name} needs exactly one 'Checked' line`);
    else if (session.checked[0]) {
      if (!isDate(/^.+, (\S+)$/.exec(session.checked[0])?.[1] ?? '')) say(`'Checked' of ${name} must be '<name>, <YYYY-MM-DD>'`);
      if (session.tasks.some((task) => !task.ticked)) say(`${name} is checked but has an unticked task`);
    }
  }
  if (approved && !tasks.length) say(`an ${status} spec needs tasks like '- [ ] T1 (R1): <task>'`);
  // Past the draft every task serves a requirement and every requirement has a task.
  if (approved) {
    for (const task of tasks) {
      if (!task.requirements.length) say(`T${task.number} names no requirement, as in '- [ ] T1 (R1): <task>'`);
      for (const name of task.requirements) {
        if (!requirements.includes(Number(/^R(\d+)$/.exec(name)?.[1]))) say(`T${task.number} names '${name}', which is not a requirement under 'Requirements'`);
      }
    }
    for (const number of requirements) if (!tasks.some((task) => task.requirements.includes(`R${number}`))) say(`R${number} has no task`);
  }
  const logged = section(doc, '## Log').flatMap((line) => /^- \[(\d{4}-\d{2}-\d{2})\] /.exec(line)?.[1] ?? []);
  for (const date of logged) if (!isDate(date)) say(`'Log' has an entry with the date ${date}, which the calendar does not have`);
  if (status === 'implemented') {
    if (tasks.some((task) => !task.ticked)) say('the spec is implemented but has unticked tasks');
    if (!logged.length) say("the spec is implemented but 'Log' has no entry like '- [<YYYY-MM-DD>] S1 (T1–T2): <results>'");
  }
}

// With `ticket` only its spec is checked: of the files named after the ticket, the only ones read, the one whose front matter has it or has no front matter.
function checkSpecs(root, problems, ticket) {
  const template = read(root, 'docs/specs/_template/spec.md', problems);
  if (!template) return;
  let found = 0;
  for (const dir of ticket === undefined ? ['docs/specs', 'docs/specs/_example'] : ['docs/specs']) {
    const byTicket = new Map();
    for (const name of names(root, dir, isDocument)) {
      if (ticket !== undefined && !name.startsWith(`${ticket}-`)) continue;
      const own = [];
      const doc = read(root, `${dir}/${name}`, own);
      if (ticket !== undefined && doc && doc.fields.ticket !== ticket) continue;
      found += 1;
      problems.push(...own);
      if (!doc) continue;
      checkFrontMatter(doc, template, problems);
      checkSpec(doc, template, problems);
      byTicket.set(doc.fields.ticket, [...(byTicket.get(doc.fields.ticket) ?? []), name]);
    }
    for (const [key, files] of byTicket) {
      if (key && files.length > 1) problems.push(`${dir}: ticket ${key} has several specs: ${files.join(', ')}`);
    }
  }
  if (ticket !== undefined && !found) problems.push(`docs/specs: no spec ${ticket}-<slug>.md with 'ticket: ${ticket}'`);
}

// An ADR of the kit begins with a front matter that has `id`. Any other document in docs/adr is history,
// such as the ADRs a project wrote in another format before the kit: it stays as it is and is not checked.
function isAdr(root, path) {
  const lines = text(join(root, path)).split('\n');
  const end = lines.indexOf('---', 1);
  return lines[0] === '---' && lines.slice(1, end < 0 ? undefined : end).some((line) => line.startsWith('id:'));
}

function checkAdrs(root, problems) {
  const template = read(root, 'docs/adr/_template.md', problems);
  if (!template) return;
  const adrs = new Map();
  // A number is taken once, by an ADR or by a document of history; of two that share one, the ADR is the one to renumber.
  const take = (number, doc) => {
    const other = adrs.get(number);
    if (!other) return void adrs.set(number, doc);
    if (doc.history && other.history) return;
    const [renumbered, kept] = doc.history ? [other, doc] : [doc, other];
    problems.push(`${renumbered.path}: number ${number} is also used by ${kept.path}`);
  };
  for (const name of names(root, 'docs/adr', isDocument)) {
    const path = `docs/adr/${name}`;
    const number = /^(\d{4})-.+\.md$/.exec(name)?.[1];
    if (!isAdr(root, path)) {
      if (number) take(number, { path, fields: {}, history: true });
      continue;
    }
    if (!number) {
      problems.push(`${path}: the name must be '0001-<slug>.md'`);
      continue;
    }
    const doc = read(root, path, problems);
    if (!doc) continue;
    checkFrontMatter(doc, template, problems);
    if (doc.fields.status === 'accepted') {
      checkFilled(doc, template, problems);
      if (!isDate(doc.fields.date)) problems.push(`${path}: an accepted ADR needs date (YYYY-MM-DD)`);
    }
    if (doc.fields.id !== number) problems.push(`${path}: id '${doc.fields.id}' differs from the number in the file name`);
    take(number, doc);
  }
  for (const doc of adrs.values()) {
    const old = doc.fields.supersedes;
    if (!old) continue;
    const superseded = adrs.get(old);
    if (!superseded) problems.push(`${doc.path}: supersedes '${old}', which does not exist`);
    else if (doc.fields.status === 'accepted' && !superseded.history && superseded.fields.status !== 'superseded') problems.push(`${superseded.path}: superseded by ${doc.path}, so its status must be superseded`);
  }
}

function checkInvestigations(root, problems) {
  const dir = 'docs/investigations';
  const template = read(root, `${dir}/_template/investigation.md`, problems);
  const steps = read(root, `${dir}/_template/roadmap.md`, problems);
  if (!template || !steps) return;
  for (const slug of names(root, dir, isFolder)) {
    const doc = read(root, `${dir}/${slug}/investigation.md`, problems);
    if (!doc) continue;
    const say = (text) => problems.push(`${doc.path}: ${text}`);
    checkFrontMatter(doc, template, problems);
    if (doc.fields.slug !== slug) say(`slug '${doc.fields.slug}' differs from the folder name '${slug}'`);
    if (doc.fields.status !== 'ready') continue;
    if (!isDate(doc.fields.date)) say('a ready investigation needs date (YYYY-MM-DD)');
    if (section(doc, '## Coverage').some((line) => /^\|[^|]*\|\s*open\s*\|/.test(line))) say("the investigation is ready but 'Coverage' has an open area");
    const decisions = section(doc, '## Decisions').map((line) => /^- (D\d+) \((\d{4}-\d{2}-\d{2})\)/.exec(line)).filter(Boolean);
    if (!decisions.length) say("the investigation is ready but 'Decisions' has no entry like '- D1 (<YYYY-MM-DD>). <question>'");
    for (const [, name, date] of decisions) if (!isDate(date)) say(`${name} has the date ${date}, which the calendar does not have`);
    checkFilled(doc, template, problems);
    const roadmap = `${dir}/${slug}/roadmap.md`;
    const lines = existsSync(join(root, roadmap)) ? text(join(root, roadmap)).split('\n') : [];
    const listed = lines.map((line) => line.trim()).filter((line) => /^- S\d+\./.test(line));
    if (!listed.length) say("the investigation is ready but roadmap.md has no step like '- S1. <step>'");
    // A step with nothing but dots after its number is empty, whatever the number; checkFilled reports the ones that are lines of the template.
    for (const line of listed) {
      if (!/[\p{L}\p{N}]/u.test(line.replace(/^- S\d+\./, '')) && !steps.lines.includes(line)) problems.push(`${roadmap}: '${line}' has no text, as in '- S1. <step>'`);
    }
    checkFilled({ path: roadmap, lines }, steps, problems);
  }
}

function checkMemory(root, problems) {
  if (!read(root, SESSION, problems)) return;
  const folder = recordsFolderProblem(root);
  if (folder) problems.push(folder);
  for (const record of readRecords(root).values()) problems.push(...record.problems, ...record.links);
}

export function check(root, { ticket } = {}) {
  const problems = [];
  checkSpecs(root, problems, ticket);
  if (ticket !== undefined) return problems;
  checkAdrs(root, problems);
  checkInvestigations(root, problems);
  checkMemory(root, problems);
  return problems;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const at = args.indexOf('--ticket');
  const ticket = at < 0 ? undefined : args.splice(at, 2)[1];
  if (at >= 0 && !ticket) {
    console.log('--ticket needs the ticket key, as in --ticket ABC-123');
    process.exit(1);
  }
  const root = resolve(args[0] ?? join(dirname(fileURLToPath(import.meta.url)), '../../..'));
  const problems = check(root, { ticket });
  for (const problem of problems) console.log(problem);
  console.log(problems.length ? `${problems.length} problem(s)` : 'ok');
  process.exit(problems.length ? 1 : 0);
}
