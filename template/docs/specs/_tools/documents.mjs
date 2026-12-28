// How the kit reads its documents: used by check.mjs next to it and by the scripts in docs/memory/_tools.
// It is a file of its own so that a check.mjs changed locally, which an update keeps, does not stop those scripts.

import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';

const DATE = /^\d{4}-\d{2}-\d{2}$/;

// A date written YYYY-MM-DD that the calendar has: not 2026-02-30.
export function isDate(value) {
  const time = Date.parse(`${value}T00:00:00Z`);
  return DATE.test(value) && !Number.isNaN(time) && new Date(time).toISOString().startsWith(value);
}

// The text of a file with LF line endings, whatever a checkout made of them.
export const text = (path) => readFileSync(path, 'utf8').replace(/\r\n/g, '\n');

// Front matter is one unindented `key: value` per line, the value plain text up to an optional ` #` comment; without `comments` a ` #` is part of the value.
export function read(root, path, problems, { comments = true } = {}) {
  if (!existsSync(join(root, path))) return void problems.push(`${path}: missing`);
  const lines = text(join(root, path)).split('\n');
  const end = lines.indexOf('---', 1);
  if (lines[0] !== '---' || end < 0) return void problems.push(`${path}: no front matter between two '---' lines`);
  const doc = { path, fields: {}, statuses: [], lines, body: lines.slice(end + 1) };
  for (const [index, line] of lines.slice(1, end).entries()) {
    const match = /^([\w-]+):(.*)$/.exec(line);
    if (!match) {
      problems.push(`${path}: line ${index + 2} of the front matter is not 'key: value'`);
      continue;
    }
    const [value, comment = ''] = comments ? match[2].split(/ #(.*)/) : [match[2]];
    if (/^(["']).*\1$/.test(value.trim())) problems.push(`${path}: the value of ${match[1]} is quoted; write it as plain text`);
    if (Object.hasOwn(doc.fields, match[1])) problems.push(`${path}: front matter key ${match[1]} is given twice`);
    doc.fields[match[1]] = value.trim();
    if (match[1] === 'status') doc.statuses = comment.split('|').map((status) => status.trim());
  }
  return doc;
}

// The lines under a `## ` heading, up to the next one.
export function section(doc, heading) {
  const start = doc.body.indexOf(heading);
  if (start < 0) return [];
  const rest = doc.body.slice(start + 1);
  const next = rest.findIndex((line) => line.startsWith('## '));
  return next < 0 ? rest : rest.slice(0, next);
}

// A document past its draft has none of its template's placeholders, such as `<statement>`, and none of its lines with `…` left unchanged.
// Code blocks and code spans are left alone: there a `<name>` may be part of a command.
export function checkFilled(doc, template, problems) {
  const placeholders = new Set(template.lines.flatMap((line) => line.match(/<[^<>\n]+>/g) ?? []));
  const unfilled = new Set(template.lines.filter((line) => line.includes('…')).map((line) => line.trim()));
  let fence = null;
  doc.lines.forEach((line, index) => {
    const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      if (marker?.startsWith(fence) && line.trim() === marker) fence = null;
      return;
    }
    if (marker) {
      fence = marker;
      return;
    }
    const found = (line.replace(/(?<!`)(`+)(?!`).*?(?<!`)\1(?!`)/g, '').match(/<[^<>\n]+>/g) ?? []).filter((part) => placeholders.has(part));
    if (found.length) problems.push(`${doc.path}: line ${index + 1} keeps the template's ${found.join(', ')}`);
    else if (line.trim() && unfilled.has(line.trim())) problems.push(`${doc.path}: line ${index + 1} is the template's '${line.trim()}', not filled in`);
  });
}

// The keys and the status of a document are the ones its template lists; a template with no status asks for none.
export function checkFrontMatter(doc, template, problems) {
  const keys = (document) => Object.keys(document.fields).sort().join(', ');
  if (keys(doc) !== keys(template)) problems.push(`${doc.path}: front matter keys ${keys(doc)}; expected ${keys(template)}`);
  if (template.statuses.length && !template.statuses.includes(doc.fields.status)) problems.push(`${doc.path}: status '${doc.fields.status}' is not one of ${template.statuses.join(', ')}`);
}

export function names(root, dir, keep) {
  if (!statSync(join(root, dir), { throwIfNoEntry: false })?.isDirectory()) return [];
  return readdirSync(join(root, dir), { withFileTypes: true }).filter(keep).map((entry) => entry.name).sort();
}

export const isDocument = (entry) => entry.isFile() && entry.name.endsWith('.md') && !entry.name.startsWith('_') && entry.name !== 'README.md';

// The parts of a comma-separated front matter value.
export const list = (value = '') => value.split(',').map((part) => part.trim()).filter(Boolean);

export const RECORDS = 'docs/memory/sessions';
export const SESSION = 'docs/memory/_template/session.md';

// Whether a path of the project that is there leads out of it, every symbolic link on the way followed.
export function leadsOut(root, path) {
  const inside = relative(realpathSync(root), realpathSync(join(root, path)));
  return isAbsolute(inside) || inside.split(sep)[0] === '..';
}

// Why the folder of the records cannot be used, or null. The records of another project are not read as those of this one.
export function recordsFolderProblem(root) {
  const stat = statSync(join(root, RECORDS), { throwIfNoEntry: false });
  if (stat && !stat.isDirectory()) return `${RECORDS}: is not a folder, so no record can be written there`;
  if (stat && leadsOut(root, RECORDS)) return `${RECORDS}: leads out of the project through a symbolic link, so its records are not read`;
  return null;
}

// The date, hour and minute of a record, written `2026-12-27T14:30+02:00`, and its moment in milliseconds; null for anything else.
function recordTime(value = '') {
  const [, day, hour, minute] = /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):([0-5]\d)(?:Z|[+-](?:0\d|1[0-4]):[0-5]\d)$/.exec(value) ?? [];
  return day && isDate(day) ? { stamp: `${day}-${hour}${minute}`, moment: Date.parse(value) } : null;
}

// The lines of a record that say something, each with the section it is in and its number in the file. Headings of the document and of sections are left out.
export function recordLines(doc) {
  const above = doc.lines.length - doc.body.length + 1;
  let section = '';
  return doc.body.flatMap((line, index) => {
    if (line.startsWith('## ')) section = line.slice(3).trim();
    return !line.trim() || /^#{1,2} /.test(line) ? [] : [{ section, line, number: above + index }];
  });
}

// A source of a record, `<path from the root>@<hash>`, as { path, hash }, or null for anything else, also for a path that leads out of the project.
export function parseSource(source) {
  const [, path, hash] = /^(.+)@([0-9a-f]{7,64})$/.exec(source) ?? [];
  return !path || /^([/\\]|[A-Za-z]:)|\\/.test(path) || path.split('/').includes('..') ? null : { path, hash };
}

// What is wrong with a record by itself. A record is never a draft: it is complete once written, and only a newer record replaces it.
// The problems name the line or the field and do not quote it: the check is run and read outside the memory too, and a record may be private.
function checkRecord(name, doc, template, problems) {
  const say = (text) => problems.push(`${doc.path}: ${text}`);
  if (template) {
    checkFrontMatter(doc, template, problems);
    checkFilled(doc, template, problems);
  }
  const { fields } = doc;
  for (const key of ['title', 'agent', 'branch']) if (!fields[key]) say(`${key} is empty`);
  // The kit reads the title as it stands, but an editor or a site that shows the record reads the front matter as YAML, and fails on these.
  if (/:(\s|$)|^([[\]{},#&*!|>'"%@`]|[-?]\s)/.test(fields.title ?? '')) say("title must have no ': ' and not begin with a sign such as '[' or '`', which YAML does not take as plain text; use a comma or other words");
  if (!doc.time) say(`date must be like 2026-12-27T14:30+02:00`);
  else if (!name.startsWith(`${doc.time.stamp}-`) || !/^[a-z0-9_]+\.md$/.test(name.slice(16))) say(`the file name must be '${doc.time.stamp}-<slug>.md', the slug in snake_case`);
  if (!/^(none|[0-9a-f]{7,64})$/.test(fields.commit ?? '')) say('commit must be a short sha or none');
  const tags = list(fields.tags);
  if (!tags.length) say('tags needs at least one tag');
  for (const [index, tag] of tags.entries()) if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(tag)) say(`tag ${index + 1} must be in lower case, its words joined with '-'`);
  for (const [index, source] of list(fields.sources).entries()) if (!parseSource(source)) say(`source ${index + 1} must be '<path from the root>@<hash>', as in src/pay.ts@3f2a91c`);
  const headings = doc.lines.map((line) => (line.startsWith('## ') ? line.slice(3).trim() : null));
  for (const [index, heading] of headings.entries()) if (heading !== null && headings.indexOf(heading) < index) say(`line ${index + 1} gives the section of line ${headings.indexOf(heading) + 1} a second time`);
  const lines = recordLines(doc);
  if (!lines.some(({ section }) => section === 'Context')) say("'Context' has no text");
  // A heading with nothing under it is mostly where a record was cut off.
  for (const [index, heading] of headings.entries()) if (heading && heading !== 'Context' && !lines.some(({ section }) => section === heading)) say(`line ${index + 1} opens a section with nothing in it`);
  let item = '';
  for (const { section, line, number } of lines) {
    if (section !== 'Facts' && section !== 'Decisions') continue;
    // An indented line goes on with the item above it.
    if (/^\s/.test(line) && item === section) continue;
    item = section;
    const at = `line ${number} under '${section}'`;
    const mark = /^- \((verified|user|unverified)\) \S/.exec(line)?.[1];
    if (!line.startsWith('- ')) say(`${at} must start with '- '`);
    else if (section === 'Decisions') {
      if (!/ By: \S/.test(line)) say(`${at} needs 'By: <path of the spec or ADR, or user>'`);
    } else if (!mark) say(`${at} needs a mark: (verified), (user) or (unverified)`);
    else if (mark === 'verified' && !/ Source: \S/.test(line)) say(`${at} is verified and needs its 'Source: <path:line or URL>'`);
  }
}

// The memory records by file name: each as `doc` with its `time`, or without a `doc` when it cannot be read; with its own `problems`;
// with the records it `replaces`, and in `links` what is wrong with the others it names under `supersedes`. A wrong link is no word about the right ones:
// an old record that someone deleted must not bring back the others that this one replaced.
export function readRecords(root) {
  if (recordsFolderProblem(root)) return new Map();
  const template = read(root, SESSION, []);
  const records = new Map(names(root, RECORDS, isDocument).map((name) => {
    const problems = [];
    let doc;
    try {
      doc = read(root, `${RECORDS}/${name}`, problems, { comments: false });
    } catch (error) {
      problems.push(`${RECORDS}/${name}: cannot be read (${error.code})`);
    }
    if (doc) {
      doc.time = recordTime(doc.fields.date);
      checkRecord(name, doc, template, problems);
    }
    return [name, { doc, problems, replaces: [], links: [] }];
  }));
  // A record replaces older ones only, so no chain of them leads back to itself.
  for (const { doc, replaces, links } of records.values()) {
    for (const [index, name] of list(doc?.fields.supersedes).entries()) {
      const old = records.get(name);
      if (!old) links.push(`${doc.path}: record ${index + 1} under supersedes is not in ${RECORDS}`);
      else if (doc.time && old.doc?.time && old.doc.time.moment >= doc.time.moment) links.push(`${doc.path}: record ${index + 1} under supersedes is not older`);
      else replaces.push(name);
    }
  }
  return records;
}
