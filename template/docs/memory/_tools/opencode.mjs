// How OpenCode keeps a conversation. Its database is internal and also holds what the person deleted, so nothing here opens it:
// the `opencode` command on this machine lists the chats and exports them, 1.x and 2.x each in a form of its own.

import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { accessSync, closeSync, constants, existsSync, fstatSync, mkdtempSync, openSync, readdirSync, readSync, realpathSync, rmSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';

import { agent, answer, mask, pasted, person, pictures } from './chat-text.mjs';

// How many commands run at once, and how long one may take.
const AT_ONCE = 4;
const LIMIT = 2 * 60 * 1000;
// Sessions on one page of the list of 2.x.
const PAGE = 1000;

const isFile = (path) => {
  try {
    if (!statSync(path).isFile()) return false;
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
};

const list = (folder) => {
  try {
    return readdirSync(folder);
  } catch {
    return [];
  }
};

// Every `opencode` command of this machine: the ones in PATH, then those in the folders of the usual installers, which an agent started from a window
// may not have in its PATH, then the one the desktop app brings along. On Windows npm writes a .cmd, which Node does not start without a shell,
// and puts the program next to it.
export function commands({ env = process.env, home = homedir(), platform = process.platform } = {}) {
  const windows = platform === 'win32';
  const path = (Object.entries(env).find(([name]) => name.toUpperCase() === 'PATH')?.[1] ?? '').split(delimiter);
  const usual = [join(home, '.opencode/bin'), join(home, '.local/bin'), join(home, '.bun/bin'), ...(windows ? [] : ['/opt/homebrew/bin', '/usr/local/bin'])];
  const names = windows ? ['opencode.exe', 'node_modules/@opencode/cli/bin/opencode.exe', 'node_modules/opencode-ai/bin/opencode.exe'] : ['opencode'];
  const settings = windows ? env.APPDATA || join(home, 'AppData/Roaming') : platform === 'darwin' ? join(home, 'Library/Application Support') : env.XDG_CONFIG_HOME || join(home, '.config');
  const app = join(settings, 'ai.opencode.desktop/cli');
  const places = [
    ...[...path, ...usual].filter((folder) => isAbsolute(folder)).flatMap((folder) => names.map((name) => join(folder, name))),
    ...list(app).map((version) => join(app, version, windows ? 'opencode-cli.exe' : 'opencode-cli')),
    ...(platform === 'darwin' ? ['/Applications', join(home, 'Applications')].map((folder) => join(folder, 'OpenCode.app/Contents/Resources/opencode-cli')) : []),
  ];
  return [...new Map(places.filter(isFile).map((file) => [realpathSync(file), file])).values()];
}

// Several commands of 1.x at once, or one next to an open OpenCode, find its database locked now and then: that passes, so such a run is repeated.
const TRIES = 8;
const wait = (time) => new Promise((finish) => setTimeout(finish, time));
async function run(cli, ...args) {
  for (let tries = 1; ; tries += 1) {
    try {
      return await once(cli, args);
    } catch (error) {
      if (tries === TRIES || !/database is locked|SQLITE_BUSY/i.test(error.message)) throw error;
      await wait(tries * 100 * (1 + Math.random()));
    }
  }
}

// Runs the command and gives what it printed. That goes to a file and not to a pipe: 1.x ends before a pipe has taken all of a long chat.
// The file loses its name at once where the system allows it, so that the text of a chat is not left behind when a run is stopped halfway.
async function once({ file, cwd, folder }, args) {
  const output = join(folder, randomUUID());
  const fd = openSync(output, 'wx+', 0o600);
  try {
    rmSync(output, { force: true });
  } catch {
    // It goes with the folder.
  }
  let timer;
  try {
    // A script runs with this Node. Plugins, updates and the list of models have no part in reading.
    const script = /\.[cm]?js$/i.test(file);
    const child = spawn(script ? process.execPath : file, script ? [file, ...args] : args, {
      cwd,
      env: { ...process.env, OPENCODE_PURE: '1', OPENCODE_DISABLE_AUTOUPDATE: '1', OPENCODE_DISABLE_MODELS_FETCH: '1' },
      stdio: ['ignore', fd, 'pipe'],
      windowsHide: true,
    });
    // Not the `timeout` of spawn: it goes on, and keeps this script waiting, when the command could not be started at all.
    timer = setTimeout(() => child.kill(), LIMIT);
    let said = '';
    child.stderr.setEncoding('utf8').on('data', (text) => {
      if (said.length < 2000) said += text;
    });
    const code = await new Promise((finish, fail) => child.once('error', fail).once('close', finish));
    if (code !== 0) throw new Error(mask(said.replace(/\x1b\[[\d;]*m/g, '')).split('\n').map((line) => line.trim()).filter((line) => line && !line.startsWith('Exporting session')).join(' ').slice(0, 200) || `it ended with ${code ?? 'a signal'}`);
    const bytes = Buffer.alloc(fstatSync(fd).size);
    for (let at = 0, size; at < bytes.length && (size = readSync(fd, bytes, at, bytes.length - at, at)); at += size);
    return bytes.toString('utf8');
  } finally {
    clearTimeout(timer);
    closeSync(fd);
  }
}

// `each` for all the items, a few at a time.
async function all(items, each) {
  const queue = [...items];
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, queue.length) }, async () => {
    while (queue.length) await each(queue.shift());
  }));
}

// The newest of the commands found: a 2.x has taken over the chats of 1.x, while a 1.x left on the machine does not see those of 2.x.
async function newest(files, place) {
  const known = [];
  let reason;
  await all(files, async (file) => {
    try {
      const version = /(\d+)\.(\d+)\.(\d+)/.exec(await run({ ...place, file }, '--version'));
      if (version) known.push({ file, version: version[0], order: version.slice(1).map(Number), at: files.indexOf(file) });
      else reason = 'it names no version';
    } catch (error) {
      reason = error.message;
    }
  });
  known.sort((a, b) => b.order[0] - a.order[0] || b.order[1] - a.order[1] || b.order[2] - a.order[2] || a.at - b.at);
  return known[0] ?? { reason };
}

// The chats of 2.x, of every folder, without those of subagents. The server that is running answers. When none is, the command gets a private one for
// itself, since it would otherwise start one that stays.
async function listSecond(cli) {
  const alone = (await run(cli, 'service', 'status')).trim() === 'stopped' ? ['--standalone'] : [];
  const get = async (path) => JSON.parse(await run(cli, 'api', 'GET', path, ...alone));
  // The first server of 2.x moves the chats of 1.x over while it already answers, and until then the list has only some of them.
  let status, reason;
  for (let tries = 0, failed = 0; tries < 40 && failed < 5; tries += 1) {
    try {
      ({ status } = await get('/api/experimental/migration/v1'));
      if (['completed', 'error'].includes(status)) break;
      failed = ['required', 'running'].includes(status) ? 0 : failed + 1;
    } catch (error) {
      // Only a server that does not know the question has nothing to move. Any other failure says nothing about the list.
      status = /(?:^|\s)HTTP 404(?: Not Found)?$/.test(error.message) ? 'completed' : undefined;
      if (status) break;
      failed += 1;
      reason = error.message;
    }
    await wait(250);
  }
  if (['required', 'running'].includes(status)) throw new Error('it is still moving the chats of version 1 over. Open OpenCode, let it finish and run this again');
  if (!['completed', 'error'].includes(status)) throw new Error(`it did not say whether all the chats of version 1 are moved over: ${reason ?? 'its answer has a form this script does not know'}`);
  const sessions = [];
  for (let path = `/api/session?limit=${PAGE}&parentID=null&order=desc`; path;) {
    const { data, cursor } = await get(path);
    if (!Array.isArray(data)) throw new Error('its list of chats has a form this script does not know');
    sessions.push(...data);
    path = data.length && cursor?.next ? `/api/session?limit=${PAGE}&cursor=${encodeURIComponent(cursor.next)}` : undefined;
  }
  return {
    sessions: sessions.filter((session) => !session?.parentID).map((session) => ({ id: session?.id, directory: session?.location?.directory })),
    read: ['session', 'export'],
    alone,
    partial: status === 'error' ? 'OpenCode could not move all the chats of version 1 over, so some of them may be missing.' : undefined,
  };
}

// 1.x lists only the project of the folder it runs in, which for git is the repository with all its worktrees, also those that were removed.
async function listFirst(cli, folders) {
  const sessions = new Map();
  for (const cwd of new Set(folders.filter((path) => existsSync(path)).map((path) => realpathSync.native(path)))) {
    const text = (await run({ ...cli, cwd }, 'session', 'list', '--format', 'json', '--max-count', '1000000')).trim();
    const found = text ? JSON.parse(text) : [];
    if (!Array.isArray(found)) throw new Error('its list of chats has a form this script does not know');
    for (const session of found) sessions.set(session?.id, session);
  }
  return { sessions: [...sessions.values()], read: ['export'], alone: [] };
}

const BY_PERSON = 'The following tool was executed by the user';
const SILENT_PARTS = new Set(['reasoning', 'step-start', 'step-finish', 'snapshot', 'patch', 'agent', 'subtask', 'retry', 'compaction']);

// A message of 1.x in the form of 2.x, as OpenCode itself moves it over, so that a chat reads the same before and after that.
function fromFirst({ info, parts }) {
  const base = { id: info?.id, time: info?.time };
  if (!Array.isArray(parts)) return base;
  const texts = parts.filter((part) => part?.type === 'text' && !part.ignored);
  const own = texts.filter((part) => !part.synthetic).map((part) => part.text);
  const unknown = parts.filter((part) => !['text', 'file', 'tool'].includes(part?.type) && !SILENT_PARTS.has(part?.type)).map((part) => ({ type: part?.type }));
  if (info?.role === 'user') {
    // A comment on lines of code is written by the person, though 1.x keeps it among the texts of the program.
    const notes = texts.flatMap((part) => part.metadata?.opencodeComment ?? []);
    const files = parts.filter((part) => part?.type === 'file').map((part) => ({ mime: part.mime, mention: part.source }));
    if (!own.length && !notes.length && !files.length && texts.length) return { ...base, type: 'synthetic', text: texts.map((part) => part.text).join('\n\n') };
    return { ...base, type: 'user', text: own.join('\n\n'), files, notes, unknown };
  }
  if (info?.role !== 'assistant') return base;
  if (info.summary === true) return { ...base, type: 'compaction' };
  return {
    ...base,
    type: 'assistant',
    // 2.x hands an answer over only once it is finished, 1.x also halfway.
    unfinished: !isTime(info.time?.completed),
    content: [...own.map((text) => ({ type: 'text', text })), ...unknown, ...parts.filter((part) => part?.type === 'tool').map(({ tool, state }) => (
      { type: 'tool', name: tool, state: state?.status === 'error' ? { ...state, error: { message: state.error } } : state, time: { created: state?.time?.start, completed: state?.time?.end } }))],
  };
}

// What the person said to a place in the code, to something on a page or to a quoted text, all of which the desktop app puts into the message.
function comment(entry, unknown) {
  const said = typeof entry?.comment === 'string' ? entry.comment.trim() : '';
  if (entry?.type === 'quote' && typeof entry.text === 'string') return [pasted(mask(entry.text)), said].filter(Boolean).join('\n');
  const about = entry?.type === 'note' ? entry.subject : entry?.path;
  if (typeof about !== 'string') {
    unknown();
    return '';
  }
  const lines = [...new Set([entry.selection?.startLine, entry.selection?.endLine].filter(Number.isFinite))].sort((a, b) => a - b);
  return said && `[comment on ${about}${lines.length ? `, ${lines.length > 1 ? 'lines' : 'line'} ${lines.join('-')}` : ''}] ${said}`;
}

// The comments in a note of the program. 2.x puts all it takes over from the texts of the program in 1.x into one, so what follows the first paragraph
// of a comment may be the contents of a file: a longer comment is cut there.
const COMMENT = /^The user made the following comment regarding (?:this file|lines? (\d+)(?: through (\d+))?) of (.+?): ([\s\S]+)$/;
const PROGRAM = /^(?:The user made the following comment regarding |Called the Read tool |Read tool failed |Reading MCP resource: |Failed to read MCP resource |\[Binary MCP resource |<system-reminder>|\s*Use the above message and context )/;
function commentsIn(text, unknown) {
  const paragraphs = typeof text === 'string' ? text.split('\n\n') : [];
  return paragraphs.flatMap((paragraph, index) => {
    const [, startLine, endLine = startLine, path, said] = COMMENT.exec(paragraph) ?? [];
    if (!said) return [];
    const next = paragraphs[index + 1];
    return [comment({ path, selection: startLine && { startLine: Number(startLine), endLine: Number(endLine) }, comment: said }, unknown) + (next === undefined || PROGRAM.test(next) ? '' : ' … cut')];
  });
}

// A request by voice is written by the agent that took the call, not by the person.
function byVoice(text) {
  const head = /^Voice delegation(?: \(continued\))?\.[^\n]*\n/.exec(text);
  if (!head) return null;
  try {
    const { instruction } = JSON.parse(text.slice(head[0].length).replace(/(?:\s*\nAttached file(?: \([^\n)]*\))?: `[^\n]*`)+\s*$/, ''));
    if (typeof instruction === 'string' && instruction.trim()) return `[said by voice, in the words of the voice agent] ${instruction.trim()}`;
  } catch {
    // Marked below.
  }
  return `[unknown wrapper, may not be the person's own words]\n${text}`;
}

// What 2.x writes among the words of the person for each file of a chat it took over from 1.x.
const LOST = /(?:^|\n\n)\[Attachment unavailable after migration: ([^\n]*) \(([^\n()]*)\)\](?=\n\n|$)/g;

function userWords(message, unknown) {
  if (typeof message.text !== 'string') {
    unknown();
    return [];
  }
  if (message.unknown?.length) unknown();
  const lost = [];
  const typed = message.text.replace(LOST, (_, name, mime) => {
    lost.push({ name, mime });
    return '';
  });
  // The desktop app keeps what was typed next to the text for the model, which has comments, quotes and paths of files written into it.
  const { displayText, comments, attachments = [] } = message.metadata ?? {};
  const shown = typeof displayText === 'string' && Array.isArray(comments) && Array.isArray(attachments);
  const text = (shown ? displayText : typed).trim();
  const files = [...(message.files ?? []), ...lost.map((file) => ({ ...file, mention: text.includes(file.name) })), ...(shown ? attachments.map((file) => ({ ...file, mention: file?.mentions?.length })) : [])];
  const images = files.filter((file) => /^image\//.test(file?.mime)).length;
  // A file the person named with @ stands in the text.
  const others = files.filter((file) => !/^image\//.test(file?.mime) && !file?.mention).length;
  const words = [
    images ? pictures(images) : '',
    others ? `[${others === 1 ? 'a file' : `${others} files`}, not shown here]` : '',
    byVoice(text) ?? text,
    ...(shown ? comments.map((entry) => comment(entry, unknown)) : []),
  ].filter(Boolean).join('\n');
  // Comments of 1.x have a mark of their own, since 2.x takes them out of the message.
  const notes = (message.notes ?? []).map((entry) => comment(entry, unknown)).filter(Boolean).join('\n');
  return [...(words ? [person(words)] : []), ...(notes ? [{ ...person(notes), as: 'comment' }] : [])];
}

// What the person answered to a tool of the agent: a choice in a question, or the comment with which they refused a step.
function replies({ name, state, time }, unknown) {
  if (state?.status === 'error') {
    const message = typeof state.error?.message === 'string' ? state.error.message.trim() : '';
    const said = /^The user rejected permission to use this specific tool call with the following feedback: ([\s\S]+)$/.exec(message)?.[1];
    // 2.x keeps the comment of the person and the reason of a plugin that refuses in one form.
    const either = state.error?.type === 'permission.rejected' && !message.startsWith('Permission denied: ') && message;
    if (!said && !either) return [];
    return [{ ...person(`[refused what the agent was about to do${said ? '' : ', by the person or by a plugin'}] ${said ?? either}`), time: time?.completed }];
  }
  if (name !== 'question' || state?.status !== 'completed') return [];
  const questions = state.input?.questions;
  const answers = state.metadata?.answers;
  if (!Array.isArray(questions) || !Array.isArray(answers)) {
    unknown();
    return [];
  }
  return answers.flatMap((reply, index) => {
    if (typeof questions[index]?.question !== 'string' || !Array.isArray(reply) || !reply.every((value) => typeof value === 'string')) {
      unknown();
      return [];
    }
    return reply.length ? [{ ...answer(questions[index].question, reply.join(', ')), time: time?.completed }] : [];
  });
}

const OTHERS = new Set(['agent-switched', 'model-switched', 'location-switched', 'system', 'skill', 'compaction', 'idle']);

// The words of one message. `before` is the message before it: 1.x keeps a command of the person as a note of the program and a tool of the agent after it.
function wordsOf(message, before, unknown) {
  if (OTHERS.has(message.type)) return [];
  if (message.type === 'user') return userWords(message, unknown);
  if (message.type === 'shell' && typeof message.command === 'string') return [person(`[command the person ran: ${message.command.trim()}]`)];
  if (message.type === 'synthetic') {
    const notes = commentsIn(message.text, unknown).join('\n');
    // Next to other words 2.x gives it a message of its own, at the same moment.
    const from = before?.type === 'user' && before.time?.created === message.time?.created ? before.id : message.id;
    return notes ? [{ ...person(notes), as: 'comment', from }] : [];
  }
  if (message.type !== 'assistant' || !Array.isArray(message.content)) {
    unknown();
    return [];
  }
  const tools = message.content.filter((part) => part?.type === 'tool');
  if (before?.type === 'synthetic' && before.text === BY_PERSON && tools.length === 1 && typeof tools[0].state?.input?.command === 'string') return [person(`[command the person ran: ${tools[0].state.input.command.trim()}]`)];
  if (message.content.some((part) => part?.type === 'text' ? typeof part.text !== 'string' : !['reasoning', 'tool'].includes(part?.type))) unknown();
  const text = message.content.filter((part) => part?.type === 'text' && typeof part.text === 'string').map((part) => part.text).join('\n').trim();
  return [...(text ? [agent(text)] : []), ...tools.flatMap((tool) => replies(tool, unknown))];
}

// The messages that stand. Going back to an earlier point only marks it until the person says something new; from there on nothing was meant to stay.
function standing(messages, revert) {
  const at = revert ? messages.findIndex((message) => (message?.info ?? message)?.id === revert.messageID) : -1;
  if (at < 0) return messages;
  const parts = messages[at].parts;
  const part = revert.partID && Array.isArray(parts) ? parts.findIndex(({ id }) => id === revert.partID) : -1;
  return part > 0 ? [...messages.slice(0, at), { ...messages[at], parts: parts.slice(0, part), cut: true }] : messages.slice(0, at);
}

// The id of a chat without what all of them begin with, so that its first letters tell it from others.
const bare = (id) => String(id).replace(/^ses_/, '');

const isTime = (value) => Number.isFinite(value) && !Number.isNaN(new Date(value).getTime());

// The folder the chat began in and then the one it was in at each message, or undefined where it is not said. 2.x can move a chat to another project and writes that down among the
// messages. 1.x names the folder with every answer of the agent, which holds for the words it answers too.
function placesOf({ info, messages }) {
  const moves = messages.filter((message) => message?.type === 'location-switched');
  const answered = new Map(messages.filter((message) => message?.info?.role === 'assistant').reverse().map((message) => [message.info.parentID, message.info.path?.cwd]));
  let place = moves.length ? moves[0].previous?.location?.directory : info.location?.directory ?? info.directory;
  return [place, ...messages.map((message) => {
    if (message?.type === 'location-switched') place = message.location?.directory;
    if (message?.info) place = (message.info.role === 'user' ? answered.get(message.info.id) : message.info.path?.cwd) ?? place;
    return place;
  })];
}

// An export as a chat, with what was said while it was in a folder of the project, for which `own` tells. The branch is not in it.
function conversation({ info, messages }, own) {
  const chat = { agent: 'opencode', id: bare(info.id), title: typeof info.title === 'string' ? info.title : '', created: info.time?.created ?? 0, fork: info.fork?.sessionID, active: 0, skipped: 0, messages: [], here: new Set(), foreign: new Set(), copied: new Set() };
  const places = placesOf({ info, messages });
  chat.elsewhere = !places.every(own);
  // What is older than a fork was copied into it.
  const made = isTime(info.time?.created) ? info.time.created : Infinity;
  const times = new Map();
  const left = standing(messages, info.revert);
  let before;
  // What was taken back is gone through too: a fork made before that still has it, and this chat tells where it was said.
  for (const [number, whole] of messages.entries()) {
    const stands = number < left.length;
    const raw = stands ? left[number] : whole;
    const message = raw?.info ? fromFirst(raw) : raw ?? {};
    const here = own(places[number + 1]);
    let partial = false;
    const unknown = () => {
      if (!partial && here && stands) chat.skipped += 1;
      partial = true;
    };
    // The end of an answer or of a tool is a sign of life too, long after the last words.
    const tools = Array.isArray(message.content) ? message.content.map((part) => part?.time) : [];
    for (const time of [message.time, ...tools]) for (const at of [time?.created, time?.completed]) if (isTime(at)) chat.active = Math.max(chat.active, at);
    const words = wordsOf(message, before, unknown);
    before = message;
    if (!words.length) continue;
    if (typeof message.id !== 'string' || !/^[\w-]+$/.test(message.id) || !isTime(message.time?.created)) {
      unknown();
      continue;
    }
    // 2.x keeps the ids of the chats it takes over from 1.x, so what was recorded before that stays recorded. An answer that goes on, or
    // was taken back in part, has another id than the whole one, as a message understood in part.
    for (const [index, { who, time: at, as, from = message.id, ...rest }] of words.entries()) {
      const time = isTime(at) ? at : message.time.created;
      const text = mask(rest.text);
      const id = `opencode:${info.id}:${from}${as ? `.${as}` : index ? `.${index}` : ''}${partial || message.unfinished || raw?.cut ? '?' : ''}`;
      // What a copy of the message in a fork has in common with it, and no other message of this chat, though it says the same at the same moment.
      const said = `${time} ${who} ${text}`;
      times.set(said, (times.get(said) ?? 0) + 1);
      const copy = `opencode@${createHash('sha256').update(`${said} ${times.get(said)}`).digest('hex').slice(0, 32)}`;
      (here ? chat.here : chat.foreign).add(copy);
      if (message.time.created < made) chat.copied.add(copy);
      if (here && stands) chat.messages.push({ id, copy, who, text, time, branch: 'none' });
    }
  }
  return chat;
}

// A fork is in the folder its parent is in when it is made, also when it goes back to a point before the parent was moved there, and then nothing in it
// says so: only the parent does. What the parent knows to be said elsewhere is left out of the fork, and, once the parent was elsewhere at all, also what
// it no longer has. OpenCode names a chat after its first words, and a fork after its parent, so the title stays only where all of them are from here.
// `known` has the chats by id, the parents that are not in the project among them, and `unread` why another could not be read, or null for a deleted one:
// of that nobody can tell, so the words stay and the title goes. For any other reason the fork waits until its parent can be read.
function settle(chat, known, unread) {
  if (chat.settled) return;
  chat.settled = true;
  if (chat.fork) {
    const parent = known.get(bare(chat.fork));
    if (parent) settle(parent, known, unread);
    chat.waits = parent ? parent.waits : unread.has(chat.fork) ? unread.get(chat.fork) : 'its id has a form this script does not know';
    chat.nameless = !parent || parent.nameless || parent.elsewhere;
    if (parent?.elsewhere) {
      chat.elsewhere = true;
      const strange = new Set([...chat.here].filter((copy) => chat.copied.has(copy) && !parent.here.has(copy)));
      for (const copy of strange) {
        chat.here.delete(copy);
        chat.foreign.add(copy);
      }
      chat.messages = chat.messages.filter(({ copy }) => !strange.has(copy));
    }
  }
  if (chat.nameless || chat.elsewhere) chat.title = '';
}

// A fork repeats the beginning of its parent under new ids but at the same moments, and 1.x does not say that it is one. The same words at the same
// millisecond in an older chat are that message; within one chat they are two. A copy whose original is gone is known by what was recorded.
function withoutCopies(chats) {
  const seen = new Set();
  for (const chat of chats.sort((a, b) => a.created - b.created || (a.id < b.id ? -1 : 1))) {
    const copies = chat.messages.map(({ copy }) => copy);
    chat.messages = chat.messages.filter(({ copy }) => !seen.has(copy));
    for (const copy of copies) seen.add(copy);
  }
}

// `folders` are the project and those it was in before; `file` is the command when the person named it. Without the folder OpenCode keeps its data in, it was not used
// here, and its command, which would make that folder, is not run.
export async function findOpenCode({ folders, file, data, session }, belongs) {
  const found = { chats: [], open: 0, notes: [], warnings: [], incomplete: [], source: '' };
  if (!file && !existsSync(data)) return found;
  const files = file ? [file] : commands();
  if (!files.length) {
    found.notes.push(`OpenCode has data in ${data}, but its command was not found, so its chats are not read. --opencode <file> names it.`);
    return found;
  }
  const folder = mkdtempSync(join(tmpdir(), 'velspek-opencode-'));
  try {
    const place = { folder, cwd: folders[0] };
    const { reason, ...cli } = { ...place, ...await newest(files, place) };
    if (!cli.version) {
      found.warnings.push(`OpenCode: ${files.join(', ')} could not be run (${reason}), so its chats are not read.`);
      return found;
    }
    found.source = `${cli.file} ${cli.version}`;
    let listed;
    try {
      listed = cli.order[0] >= 2 ? await listSecond(cli) : await listFirst(cli, folders);
    } catch (error) {
      found.warnings.push(`OpenCode: the list of its chats could not be read (${error.message}), so none of them are.`);
      return found;
    }
    if (listed.partial) found.warnings.push(listed.partial);
    const chosen = [];
    let unknown = 0;
    for (const { id, directory } of listed.sessions) {
      if (typeof id !== 'string' || !/^[\w-]+$/.test(id) || typeof directory !== 'string' || !isAbsolute(directory)) unknown += 1;
      else if (belongs(directory)) chosen.push(id);
    }
    const places = new Map();
    const own = (place) => {
      if (!places.has(place)) places.set(place, typeof place === 'string' && isAbsolute(place) && belongs(place));
      return places.get(place);
    };
    const get = async (id) => {
      const chat = JSON.parse(await run(cli, ...listed.read, id, ...listed.alone));
      if (chat?.info?.id !== id || !Array.isArray(chat.messages)) throw new Error('its form is not known to this script');
      return conversation(chat, own);
    };
    const known = new Map(), unread = new Map();
    const read = (ids) => all(ids, async (id) => {
      try {
        known.set(bare(id), await get(id));
      } catch (error) {
        unread.set(id, error instanceof SyntaxError ? 'it was cut off' : /\bSession not found\b/i.test(error.message) ? null : error.message);
      }
    });
    await read(chosen);
    const unreadable = [...unread.keys()];
    // The chats that were forked and are not in the project themselves, up to the first of each line.
    const asked = new Set(chosen);
    for (;;) {
      const missing = [...new Set([...known.values()].map(({ fork }) => fork))].filter((id) => typeof id === 'string' && /^[\w-]+$/.test(id) && !asked.has(id));
      if (!missing.length) break;
      for (const id of missing) asked.add(id);
      await read(missing);
    }
    for (const chat of known.values()) settle(chat, known, unread);
    const taken = chosen.flatMap((id) => known.get(bare(id)) ?? []);
    const waiting = taken.filter(({ waits }) => waits);
    const chats = taken.filter(({ waits }) => !waits);
    withoutCopies(chats);
    let silent = 0;
    for (const chat of chats) {
      // The current chat is read only so that a fork of it is known as one.
      if (session && `ses_${chat.id}` === session) found.open += 1;
      else if (chat.messages.length) found.chats.push({ ...chat, messages: chat.messages.sort((a, b) => a.time - b.time) });
      else if (chat.skipped) found.incomplete.push(chat);
      else if (!chat.elsewhere) silent += 1;
    }
    const elsewhere = chats.filter((chat) => chat.elsewhere).length;
    if (elsewhere) found.notes.push(`OpenCode chats that were in another folder for a time: ${elsewhere}. What was said there is left out, with their titles, also from their forks.`);
    if (unknown) found.warnings.push(`OpenCode chats with no folder or id in a form this script knows (any project): ${unknown}.`);
    const names = (ids) => `${ids.length} (${ids.map((id) => bare(id).slice(0, 8)).sort().join(', ')})`;
    if (unreadable.length) found.warnings.push(`OpenCode chats that could not be exported: ${names(unreadable)}. The first reason: ${unread.get(unreadable[0]) ?? 'it was deleted meanwhile'}.`);
    if (waiting.length) found.warnings.push(`OpenCode forks left for later: ${names(waiting.map(({ id }) => id))}. The chat they come from could not be read, and only that one tells whether all of it was said in this project. The first reason: ${waiting[0].waits}.`);
    if (silent) found.notes.push(`OpenCode chats without a conversation of their own, such as a fork nobody went on with: ${silent}.`);
    return found;
  } finally {
    rmSync(folder, { recursive: true, force: true, maxRetries: 3 });
  }
}
