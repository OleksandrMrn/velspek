// How Codex keeps a conversation. The rollout belongs to the folder in its first line.
// The other lines may name many folders, for instance in the output of a command.

import { spawn } from 'node:child_process';
import { closeSync, createReadStream, openSync, readdirSync, readFileSync } from 'node:fs';
import { basename, isAbsolute, join } from 'node:path';
import * as zlib from 'node:zlib';

import { mask, PASTED } from './chat-text.mjs';

// Codex prefers the plain file when both names exist. A background job may exchange them even
// between listing the folder and opening the file. Once open, keep the handle for the whole read.
function* files(folder, warnings) {
  let entries;
  try {
    entries = readdirSync(folder, { withFileTypes: true });
  } catch (error) {
    if (error.code !== 'ENOENT') warnings.push(`Could not list a Codex folder (${error.code}). Some chats may be missing.`);
    return;
  }
  const names = new Set(entries.filter((entry) => entry.isFile()).map((entry) => entry.name));
  for (const name of [...names].sort()) {
    if (!/^rollout-.*\.jsonl(?:\.zst)?$/.test(name)) continue;
    if (name.endsWith('.zst') && names.has(name.slice(0, -4))) continue;
    yield join(folder, name);
  }
  for (const entry of entries) if (entry.isDirectory()) yield* files(join(folder, entry.name), warnings);
}

const NO_ZSTD = new Error('Zstd unavailable');

// Stop at the first line for another project, including when the decoder is a separate process.
// A line (also the first one) may be longer than a chunk, and a character may straddle two chunks.
export async function readRollout(file, consume, decoder = {}) {
  let fd;
  try {
    fd = openSync(file, 'r');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    file = file.endsWith('.zst') ? file.slice(0, -4) : `${file}.zst`;
    fd = openSync(file, 'r');
  }

  const compressed = file.endsWith('.zst');
  let input, stream, child, exit;
  try {
    if (compressed && !zlib.createZstdDecompress) {
      if (decoder.missing) throw NO_ZSTD;
      child = spawn('zstd', ['-dcq'], { stdio: [fd, 'pipe', 'ignore'], windowsHide: true });
      // The child reads the open file on stdin. No file name or shell command is passed to it.
      exit = new Promise((finish) => {
        child.once('error', (error) => finish(error.code));
        child.once('close', finish);
      });
      stream = child.stdout;
    } else {
      input = createReadStream(file, { fd });
      fd = undefined;
      stream = compressed ? input.pipe(zlib.createZstdDecompress()) : input;
      if (compressed) input.on('error', (error) => stream.destroy(error));
    }
    let tail = '';
    for await (const chunk of stream.setEncoding('utf8')) {
      const lines = (tail + chunk).split('\n');
      tail = lines.pop();
      for (const line of lines) if (!consume(line)) return;
    }
    if (child) {
      const code = await exit;
      if (code === 'ENOENT') {
        decoder.missing = true;
        throw NO_ZSTD;
      }
      if (code !== 0) throw new Error('zstd failed');
    }
    if (tail) consume(tail);
  } finally {
    if (fd !== undefined) closeSync(fd);
    input?.destroy();
    stream?.destroy();
    // The file is closed a moment later, and until then Windows lets nobody remove or replace it.
    if (input && !input.closed) await new Promise((finish) => input.once('close', finish));
    if (child && child.exitCode === null && child.signalCode === null) child.kill();
    await exit;
  }
}

const parse = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

// The last name in the append-only index wins. The import ledger is useful even when the source
// file was deleted. Do not follow the paths in either file.
function indexes(home, warnings) {
  const names = new Map();
  const imported = new Set();
  let damaged = 0;
  try {
    for (const line of readFileSync(join(home, 'session_index.jsonl'), 'utf8').split('\n')) {
      if (!line.trim()) continue;
      const entry = parse(line);
      if (typeof entry?.id === 'string' && typeof entry.thread_name === 'string') names.set(entry.id, entry.thread_name);
      else damaged += 1;
    }
  } catch (error) {
    if (error.code !== 'ENOENT') warnings.push('Could not read session_index.jsonl. Some Codex chats may have no title.');
  }
  if (damaged) warnings.push(`Lines not understood in session_index.jsonl: ${damaged}. Some Codex chats may have no title.`);
  try {
    const ledger = JSON.parse(readFileSync(join(home, 'external_agent_session_imports.json'), 'utf8'));
    for (const record of ledger.records) {
      if (typeof record?.imported_thread_id !== 'string') throw new Error('missing thread id');
      imported.add(record.imported_thread_id);
    }
  } catch (error) {
    if (error.code !== 'ENOENT') warnings.push('Could not read the Codex import ledger. Only imports marked in the chats themselves can be recognized.');
  }
  return { names, imported };
}

const person = (text) => ({ who: 'USER', text });
const agent = (text) => ({ who: 'AGENT', text });
const answer = (question, reply) => person(`[answer to the agent's question "${question}"] ${reply}`);
const pasted = (text) => `[pasted, not the person's own words: ${text.slice(0, PASTED)}${text.length > PASTED ? ' … cut' : ''}]`;

// The desktop puts files and browser state before the request. A pasted file may have only
// a path here. Never open it or hand over a list of local paths as the person's words.
function request(text, unknown) {
  const first = text.split('\n', 1)[0].trimEnd();
  const markers = [...text.matchAll(/^## My request(?: for Codex)?:?[ \t]*\r?$/gim)];
  // A pasted text may have such a line of its own, so after one only the last is sure to be the desktop's.
  const marker = /^# Files pasted by the user:?[ \t]*\r?$/im.test(text.slice(0, markers[0]?.index)) ? markers.at(-1) : markers[0];
  const before = marker ? text.slice(0, marker.index).trimEnd() : text;
  const header = /^# (Files mentioned by the user|Files pasted by the user|In app browser|Context from my IDE setup):?$/i.test(first);
  const browser = /^<in-app-browser-context(?:\s[^>]*)?>[\s\S]*<\/in-app-browser-context>$/i.test(before);
  if (!header && !browser) {
    // A heading or a bit of HTML can be the request itself. Keep even a possible new wrapper.
    if ((marker && first.startsWith('# ')) || /^<([a-z][\w-]*)(?:\s[^>]*)?>[\s\S]*<\/\1>$/i.test(before)) {
      unknown();
      return `[unknown wrapper, may not be the person's own words]\n${text}`;
    }
    return text;
  }
  if (!marker) {
    unknown();
    return '';
  }
  const own = text.slice(marker.index + marker[0].length).trim();
  if (browser) return own;
  const paste = before.split(/^# Files pasted by the user:?[ \t]*\r?$/im)[1];
  if (paste === undefined) return own;
  const body = paste.split(/^# (?:Files mentioned by the user|In app browser)/im)[0].replace(/^## [^\n]*$/gm, '').trim();
  return [body ? pasted(mask(body)) : '[a pasted file, not shown here]', own].filter(Boolean).join('\n');
}

// A voice handoff has an instruction for another agent in <input>. Only its transcript delta
// gives the speakers. A row without a speaker cannot safely be assigned to either of them.
function transcript(text, unknown) {
  const delta = /<transcript_delta>([\s\S]*?)<\/transcript_delta>/.exec(text)?.[1].trim();
  if (!delta || !text.endsWith('</realtime_delegation>')) {
    unknown();
    return [];
  }
  return delta.split(/\r?\n/).flatMap((line) => {
    const match = /^(user|assistant): (.+)$/.exec(line);
    if (!match) {
      unknown();
      return [];
    }
    const words = match[2].replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', '"').replaceAll('&apos;', "'").replaceAll('&amp;', '&');
    return [match[1] === 'user' ? person(words) : agent(words)];
  });
}

const context = /^(?:# AGENTS\.md instructions[^\n]*\n\s*<INSTRUCTIONS>|<(?:environment_context|user_instructions|subagent_notification|turn_aborted|skill|heartbeat|internal_model_context|agent_message_board_notification|inter_agent_communication|permissions|collaboration_mode|hook_prompt)\b)/i;

function userWords(text, pictures, unknown) {
  text = text.trim();
  if (context.test(text)) return [];
  if (text.startsWith('<realtime_delegation>')) return transcript(text, unknown);
  const reply = /^<send_user_message_question_reply>([\s\S]*)<\/send_user_message_question_reply>$/.exec(text);
  if (reply) {
    const entries = [parse(reply[1])].flat();
    if (!entries.length) unknown();
    return entries.flatMap((entry) => {
      if (entry?.isSecret || entry?.is_secret) return [];
      if (typeof entry?.answer === 'string' && typeof entry.question === 'string') return [answer(entry.question, entry.answer)];
      unknown();
      return [];
    });
  }
  const own = request(text, unknown);
  const picture = pictures ? `[${pictures === 1 ? 'a picture' : `${pictures} pictures`}, not shown here]` : '';
  return own || picture ? [person([picture, own].filter(Boolean).join('\n'))] : [];
}

function completed(item, unknown) {
  if (item.type === 'Plan') {
    if (typeof item.text === 'string' && item.text.trim()) return [agent(`[plan] ${item.text.trim()}`)];
    unknown();
    return [];
  }
  const user = item.type === 'UserMessage';
  const words = [];
  let pictures = 0;
  if (!Array.isArray(item.content) || !item.content.length) {
    unknown();
    return [];
  }
  for (const part of item.content) {
    if (part?.type === (user ? 'text' : 'Text') && typeof part.text === 'string') {
      if (!user || !context.test(part.text.trimStart())) words.push(part.text);
    } else if (user && ['image', 'local_image'].includes(part?.type)) pictures += 1;
    else if (!user || !['mention', 'skill'].includes(part?.type)) unknown();
  }
  const text = words.join('\n').trim();
  return user ? userWords(text, pictures, unknown) : text ? [agent(text)] : [];
}

// The synchronous question tool returns JSON. Only an answer to a known question from that
// very call is a person's reply. An unrelated tool may print exactly the same JSON.
function answers(questions, output, unknown) {
  const text = Array.isArray(output) ? output.map((part) => part?.text ?? '').join('') : output;
  const replies = parse(text)?.answers;
  if (!replies || typeof replies !== 'object' || Array.isArray(replies)) {
    unknown();
    return [];
  }
  return Object.entries(replies).flatMap(([id, reply]) => {
    const question = questions.find((q) => q?.id === id);
    if (question?.isSecret || question?.is_secret) return [];
    if (typeof question?.question === 'string' && Array.isArray(reply?.answers) && reply.answers.every((value) => typeof value === 'string')) return [answer(question.question, reply.answers.join(', '))];
    unknown();
    return [];
  });
}

// Only events meant for the conversation supply the two speakers. The raw Responses history
// also contains instructions under the user role, tools, summaries and messages between agents.
const OTHER_LINES = new Set(['session_meta', 'turn_context', 'compacted', 'world_state', 'token_usage_record', 'inter_agent_communication', 'inter_agent_communication_metadata', 'retained_context', 'dynamic_tools_updated', 'security_risk_score', 'realtime_item']);
const OTHER_ITEMS = new Set(['Reasoning', 'CommandExecution', 'McpToolCall', 'FunctionCallOutput', 'DynamicToolCall', 'CollabAgentToolCall', 'HookPrompt', 'SubAgentActivity', 'WebSearch', 'ImageView', 'ImageGeneration', 'Extension', 'FileChange', 'ContextCompaction', 'EnteredReviewMode', 'ExitedReviewMode']);
const OTHER_EVENTS = new Set(['token_count', 'thread_settings_applied', 'agent_reasoning', 'agent_reasoning_raw_content', 'context_compacted', 'entered_review_mode', 'exited_review_mode', 'patch_apply_end', 'web_search_end', 'image_generation_end', 'sub_agent_activity', 'mcp_tool_call_end', 'undo_completed', 'item_started', 'plan_update', 'thread_goal_updated', 'raw_response_completed']);
const OTHER_RESPONSES = new Set(['message', 'agent_message', 'reasoning', 'function_call', 'function_call_output', 'custom_tool_call', 'custom_tool_call_output', 'local_shell_call', 'web_search_call', 'image_generation_call', 'ghost_snapshot', 'compaction', 'additional_tools', 'tool_search_call', 'tool_search_output', 'configuration_update', 'context_compaction']);
const importedTurn = (id) => typeof id === 'string' && id.startsWith('external-import-turn-');

function turn(id) {
  return { id, started: false, user: false, messages: [], modern: false, raw: 0 };
}

// Prefer completed messages for a whole turn. The older events may repeat them under different
// ids. Plan completions and the replies to questions can occur in either kind of history.
function conversation(meta, title, imported) {
  const chat = { agent: 'codex', id: meta.id, title, skipped: 0, imported, messages: [] };
  const branch = typeof meta.git?.branch === 'string' && meta.git.branch ? mask(meta.git.branch).replace(/\s+/g, ' ') : 'none';
  const questions = new Map();
  const turns = [];
  let active = turn();
  let external = imported;
  let number = 0;
  function finish(id) {
    // Raw model input between turns is worth reporting, but a rollback must skip over it.
    if (active.started || active.modern || active.messages.length) turns.push(active);
    else chat.skipped += active.raw;
    active = turn(id);
    questions.clear();
  }
  function line(raw) {
    if (!raw.trim()) return;
    number += 1;
    const row = parse(raw);
    const p = row?.payload;
    let partial = false;
    const unknown = () => {
      if (!partial) chat.skipped += 1;
      partial = true;
    };
    if (!p || typeof p !== 'object' || Array.isArray(p)) return unknown();
    const event = row.type === 'event_msg';
    if (event && (p.type === 'task_started' || p.type === 'turn_started')) {
      finish(p.turn_id);
      active.started = true;
      external = importedTurn(p.turn_id) || (external && !p.turn_id);
      if (external) chat.imported = true;
      return;
    }
    if (event && ['task_complete', 'turn_complete', 'turn_aborted'].includes(p.type)) {
      // The end of a turn may be written after the next one has started, and is not the end of that one.
      if (!p.turn_id || !active.id || p.turn_id === active.id) finish();
      return;
    }
    if (event && p.type === 'thread_rolled_back') {
      finish();
      if (!Number.isInteger(p.num_turns) || p.num_turns <= 0) return unknown();
      // Codex counts the turns with a message of the person here, not its own, such as a compaction.
      let at = turns.length;
      for (let left = p.num_turns; at && left;) if (turns[(at -= 1)].user) left -= 1;
      turns.splice(at);
      return;
    }
    // An import may have no ledger entry. A later sync can add another imported turn without
    // a second marker. Resume only at the start of a native Codex turn.
    const item = p.item;
    if (event && ((p.type === 'agent_message' && p.message === '<EXTERNAL SESSION IMPORTED>') ||
      (item?.type === 'AgentMessage' && item.content?.[0]?.text === '<EXTERNAL SESSION IMPORTED>'))) {
      turns.length = 0;
      active = turn();
      chat.imported = external = true;
      return;
    }
    if (external || importedTurn(p.turn_id)) {
      chat.imported = true;
      return;
    }
    if (row.type === 'session_meta' && p.id === meta.forked_from_id) chat.copiedFrom ??= Number.isSafeInteger(row.ordinal) ? row.ordinal : number;
    if (OTHER_LINES.has(row.type)) return;
    // What an older turn still had to say belongs to it, also after the next one has started.
    const late = event && p.turn_id && p.turn_id !== active.id ? turns.find(({ id }) => id === p.turn_id) : undefined;
    if (event && p.turn_id && p.turn_id !== active.id && !late) {
      if (active.id) finish(p.turn_id);
      else active.id = p.turn_id;
    }

    const completion = event && p.type === 'item_completed';
    let parts, key, legacy = false;
    if (completion) {
      if (OTHER_ITEMS.has(item?.type)) return;
      if (!['UserMessage', 'AgentMessage', 'Plan'].includes(item?.type)) return unknown();
      parts = completed(item, unknown);
      key = item.id;
    } else if (event && ['user_message', 'agent_message'].includes(p.type)) {
      if (typeof p.message !== 'string') return unknown();
      legacy = true;
      key = p.id ?? p.client_id;
      const pictures = (p.images?.length ?? 0) + (p.local_images?.length ?? 0);
      parts = p.type === 'user_message' ? userWords(p.message, pictures, unknown) : [agent(p.message.trim())];
    } else if (row.type === 'response_item') {
      if (p.type === 'function_call' && p.name === 'request_user_input' && (!p.namespace || p.namespace === 'functions')) {
        const args = parse(p.arguments);
        if (!p.call_id || !Array.isArray(args?.questions)) return unknown();
        questions.set(p.call_id, args.questions);
        return;
      }
      if (p.type === 'function_call_output' && questions.has(p.call_id)) {
        parts = answers(questions.get(p.call_id), p.output, unknown);
        questions.delete(p.call_id);
        key = p.call_id;
      } else if (p.type === 'message' && p.role === 'user' && Array.isArray(p.content)) {
        const text = p.content.filter((part) => part?.type === 'input_text').map((part) => part.text).join('\n').trim();
        const command = /^<user_shell_command>\s*<command>([\s\S]*?)<\/command>[\s\S]*<\/user_shell_command>$/.exec(text);
        if (!command) {
          if (text.startsWith('<user_shell_command>')) return unknown();
          if (!context.test(text)) {
            active.raw += 1;
            active.user = true;
          }
          return;
        }
        parts = [person(`[command the person ran: ${command[1].trim()}]`)];
        key = p.id;
      } else {
        if (p.type === 'message' && ['assistant', 'user'].includes(p.role)) active.raw += 1;
        if (!OTHER_RESPONSES.has(p.type)) unknown();
        return;
      }
    } else {
      if (!event || !OTHER_EVENTS.has(p.type)) unknown();
      return;
    }

    // Older rollouts kept rollbacks without turn boundaries. Each new user message starts a
    // turn there. Look for the previous one in the same form so a second copy starts no turn.
    if (event && !late && !active.started && !active.id && parts.some((part) => part.who === 'USER') &&
      active.messages.some((message) => message.who === 'USER' && message.legacy === legacy)) finish();
    const target = late ?? active;
    if (completion && item.type !== 'Plan') target.modern = true;
    if (event && (p.type === 'user_message' || item?.type === 'UserMessage')) target.user = true;

    const time = Number.isFinite(p.completed_at_ms) ? p.completed_at_ms : Date.parse(row.timestamp);
    if (Number.isNaN(new Date(time).getTime())) return unknown();
    const ordinal = Number.isSafeInteger(row.ordinal) ? row.ordinal : number;
    // Ids such as item-1 start over in every migrated chat. Old events may have no id at all.
    const local = typeof key === 'string' && /^[\w-]+$/.test(key) && mask(key) === key ? key : `line:${ordinal}`;
    for (const [index, { who, text }] of parts.entries()) {
      if (!text) continue;
      const id = `codex:${meta.id}:${local}${index ? `.${index}` : ''}${partial ? '?' : ''}`;
      target.messages.push({ id, who, text: mask(text), time, branch, legacy, ordinal, thread: p.thread_id, turn: target.id, local });
    }
  }
  function result() {
    finish();
    for (const entry of turns) {
      if (!entry.messages.length && !entry.modern) chat.skipped += entry.raw;
      for (const message of entry.messages) if (!entry.modern || !message.legacy) chat.messages.push(message);
    }
    return chat;
  }
  return { line, result };
}

// A revert keeps the thread id, but gives its new file a rollout id of its own. The retained
// prefix ends just before end_ordinal_exclusive. A fork can refer to a prefix in another thread
// instead of copying it: that prefix is already read with the original chat.
function histories(files, warnings) {
  const byFile = new Map(files.map((file) => [file.rollout, file]));
  const latest = new Map();
  const replaced = new Set();
  for (const file of files) {
    const prior = byFile.get(file.base?.thread_id);
    if (prior && prior !== file && file.id === prior.id) replaced.add(prior);
  }
  for (const file of files) {
    if (replaced.has(file)) continue;
    let prior = file;
    const visited = new Set([file]);
    while (prior.base) {
      const base = prior.base;
      prior = byFile.get(base.thread_id);
      if (!prior) {
        warnings.push(`Codex chat ${file.id.slice(0, 8)}: the file with its earlier history was not found in this project.`);
        break;
      }
      if (prior.id !== file.id) break;
      if (visited.has(prior) || !Number.isInteger(base.end_ordinal_exclusive)) {
        file.skipped += 1;
        break;
      }
      visited.add(prior);
      file.messages = prior.messages.filter((message) => message.ordinal < base.end_ordinal_exclusive).concat(file.messages);
      file.skipped += prior.skipped;
      file.imported ||= prior.imported;
    }
    if (latest.has(file.id)) {
      // A second physical copy can also turn up during archive or restore.
      const previous = latest.get(file.id);
      file.messages = previous.messages.concat(file.messages);
      file.skipped += previous.skipped;
    }
    latest.set(file.id, file);
  }

  // A copied fork starts with its parent's events. Compare only ids on that lineage, never
  // the words: two identical replies, even in the same turn, are two messages. An event without
  // an id goes by its line, counted from the first line of the parent, which is copied too.
  const chats = [...latest.values()];
  const own = new Map();
  for (const chat of chats) {
    if (!chat.parent || chat.base) continue;
    const parent = latest.get(chat.parent);
    const shift = chat.copiedFrom ?? 0;
    let copied = 0;
    for (const message of chat.messages) {
      const original = parent?.messages[copied];
      const local = message.local === `line:${message.ordinal}` ? `line:${message.ordinal - shift}` : message.local;
      const sameEvent = original && original.local === local && original.who === message.who &&
        (original.time === message.time || (original.turn && original.turn === message.turn));
      const inherited = message.thread === chat.parent || message.ordinal < chat.boundary;
      if (!inherited && !sameEvent) break;
      copied += 1;
    }
    if (!parent && !copied) warnings.push(`Codex chat ${chat.id.slice(0, 8)}: fork parent unavailable, cannot check for a copied beginning.`);
    else if (chat.copiedFrom !== undefined && parent?.messages.length && chat.messages.length && !copied) warnings.push(`Codex chat ${chat.id.slice(0, 8)}: the copied beginning was not recognized and may come twice.`);
    own.set(chat, chat.messages.slice(copied));
  }
  for (const [chat, messages] of own) chat.messages = messages;
  return chats;
}

const short = (file) => basename(file).replace(/^rollout-(?:\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-)?/, '').split('.')[0].slice(0, 8).replace(/[^\w-]/g, '_');
const fileCount = (n) => `${n} ${n === 1 ? 'file' : 'files'}`;

// A Codex home serves every project. When the header cannot be read, even the project
// is unknown. Count such files separately from the conversations of this project.
export async function findCodex(home, belongs, thread, session) {
  const notes = [];
  const warnings = [];
  const { names, imported } = indexes(home, warnings);
  const decoder = {};
  const read = [], unknown = [], unreadable = [], incomplete = [], other = [];
  let open = 0, compressed = 0, subagents = 0, automated = 0, imports = 0, silent = 0;
  for (const dir of ['sessions', 'archived_sessions']) {
    for (const file of files(join(home, dir), warnings)) {
      let header = false, chat, meta;
      try {
        await readRollout(file, (line) => {
          if (chat) {
            chat.line(line);
            return true;
          }
          header = true;
          const row = parse(line);
          meta = row?.payload;
          if (row?.type !== 'session_meta' || typeof meta?.cwd !== 'string' || !isAbsolute(meta.cwd) || typeof meta.id !== 'string' || !/^[\w-]+$/.test(meta.id)) {
            unknown.push(short(file));
            return false;
          }
          if (!belongs(meta.cwd)) return false;
          if (meta.source?.subagent || meta.thread_source === 'subagent' || meta.parent_thread_id || meta.subagent_history_start_ordinal != null) subagents += 1;
          else if (meta.source === 'exec' || meta.source === 'mcp') automated += 1;
          else if (!['cli', 'vscode'].includes(meta.source) || (meta.thread_source && meta.thread_source !== 'user')) other.push(meta.id.slice(0, 8));
          else if (meta.id === thread || meta.id === session || (session && session === meta.session_id)) open += 1;
          else chat = conversation(meta, names.get(meta.id) ?? '', imported.has(meta.id));
          return Boolean(chat);
        }, decoder);
        if (!header) unknown.push(short(file));
        if (!chat) continue;
        const result = chat.result();
        const rollout = /([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.jsonl/i.exec(file)?.[1] ?? meta.id;
        read.push({ ...result, rollout, base: meta.history_base, parent: meta.forked_from_id, boundary: meta.forked_from_ordinal_exclusive });
      } catch (error) {
        if (error === NO_ZSTD) compressed += 1;
        else unreadable.push(short(file));
      }
    }
  }
  const chats = [];
  for (const chat of histories(read, warnings)) {
    if (chat.imported) imports += 1;
    if (chat.skipped && !chat.messages.length) incomplete.push(chat);
    if (chat.messages.length) {
      chat.messages.sort((a, b) => a.time - b.time);
      chats.push(chat);
    } else if (!chat.imported && !chat.parent) silent += 1;
  }
  if (compressed) warnings.push(`Codex: ${compressed} compressed ${compressed === 1 ? 'file' : 'files'} not read (any project). No Zstd decoder available. Run with Node 22.15+ or 24.`);
  if (unknown.length) warnings.push(`Codex: ${fileCount(unknown.length)} with an unknown first line or no project folder (any project): ${unknown.join(', ')}.`);
  if (unreadable.length) warnings.push(`Codex: ${fileCount(unreadable.length)} could not be read (any project): ${unreadable.join(', ')}.`);
  if (other.length) warnings.push(`Codex chats with other or unknown sources left out: ${other.length} (${other.join(', ')}).`);
  if (automated) notes.push(`Codex chats from exec or mcp left out: ${automated}. Their prompts may come from a program.`);
  if (subagents) notes.push(`Codex subagent chats left out: ${subagents}.`);
  if (imports) notes.push(`Codex chats with imported history: ${imports}. Left out the imported part even if the original is gone.`);
  if (silent) notes.push(`Codex chats without a recognized conversation: ${silent}.`);
  return { home, chats, open, notes, warnings, incomplete };
}
