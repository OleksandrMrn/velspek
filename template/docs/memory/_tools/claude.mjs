// How Claude Code keeps a chat, including what the person said while the agent worked.

import { createHash } from 'node:crypto';
import { closeSync, openSync, readdirSync, readFileSync, readSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { StringDecoder } from 'node:string_decoder';

import { mask, PASTED } from './chat-text.mjs';

const CHUNK = 256 * 1024;

// The folder one line of a chat file names as its own, or null. A `cwd` deeper in the line, as in the output of a tool, may be of another project.
function folderOf(line) {
  if (!line.includes('"cwd"')) return null;
  try {
    const { cwd } = JSON.parse(line);
    return typeof cwd === 'string' ? cwd : null;
  } catch {
    return null;
  }
}

// The folder a chat was started in, the first one its file names, or null. The name of the folder the file is in is not enough: Claude Code shortens it.
// The file is read only as far as needed, which is mostly its beginning, but a chat may open with a large attachment.
function startedIn(file) {
  const handle = openSync(file, 'r');
  try {
    const buffer = Buffer.alloc(CHUNK);
    const decoder = new StringDecoder('utf8');
    let text = '';
    for (let size = readSync(handle, buffer); size; size = readSync(handle, buffer)) {
      const lines = (text + decoder.write(buffer.subarray(0, size))).split('\n');
      text = lines.pop();
      for (const line of lines) {
        const folder = folderOf(line);
        if (folder) return folder;
      }
    }
    return folderOf(text);
  } finally {
    closeSync(handle);
  }
}

// What a person wrote, without what the agent's program put around it. Pasted text is theirs to have pasted, not their words.
function personText(text) {
  const command = /<command-name>\s*(\S+?)\s*<\/command-name>/.exec(text)?.[1];
  const args = /<command-args>([\s\S]*?)<\/command-args>/.exec(text)?.[1].trim();
  const own = text
    .replace(/<(system-reminder|task-notification|command-[a-z]+|local-command-[a-z]+|ide_[a-z_]+|bash-stdout|bash-stderr|[a-z-]+-event)\b[^>]*>[\s\S]*?<\/\1>/g, '')
    .replace(/<bash-input>([\s\S]*?)<\/bash-input>/g, (_, typed) => `[command the person ran: ${typed.trim()}]`)
    .replace(/<pasted_content\b[^>]*>([\s\S]*?)<\/pasted_content\b[^>]*>/g, (_, pasted) => `[pasted, not the person's own words: ${pasted.trim().slice(0, PASTED)}${pasted.trim().length > PASTED ? ' … cut' : ''}]`)
    .replace(/^\[(?:Request interrupted|Image)[^\]]*\]\s*$/gm, '')
    .trim();
  return [command && args ? `${command.startsWith('/') ? '' : '/'}${command} ${args}` : '', own].filter(Boolean).join('\n');
}

// What a person answered to a tool call of the agent, from the output the program wrote in its place, or null for the output of a tool.
// A refusal has their comment in it, and the approval of a plan the plan, which stands nowhere else among the words of the agent.
function answerTo({ content, is_error: failed }, result) {
  const text = typeof content === 'string' ? content : Array.isArray(content) ? content.map((part) => part?.text ?? '').join('\n') : '';
  if (failed && /^The user doesn't want to (?:proceed with this tool use|take this action)/.test(text)) {
    const comment = /\bthe user said:\s*([\s\S]*)/.exec(text)?.[1].trim();
    return [{ who: 'USER', text: `[refused what the agent was about to do]${comment ? ` ${comment}` : ''}` }];
  }
  if (text.startsWith('User has approved your plan') && typeof result?.plan === 'string') return [{ who: 'AGENT', text: `[plan] ${result.plan.trim()}` }, { who: 'USER', text: '[approved this plan]' }];
  return null;
}

// What a person typed while the agent was working is kept as an attachment; as a message of theirs, or null for a notice of the program or of another agent.
function typedMeanwhile({ attachment, ...entry }) {
  if (attachment?.type !== 'queued_command' || attachment.isMeta) return null;
  if (attachment.origin ? attachment.origin.kind !== 'human' : attachment.commandMode !== 'prompt') return null;
  return { ...entry, type: 'user', origin: { kind: 'human' }, message: { content: attachment.prompt } };
}

// The messages of one line of a chat file: what the person and the agent said to each other. Everything else, such as thinking, tool calls and their output,
// summaries of a long chat and reports of other agents, is left out. An answer picked in a question of the agent is a word of the person too.
function messagesOf(entry) {
  if (!['user', 'assistant'].includes(entry.type) || entry.isMeta || entry.isSidechain || entry.isCompactSummary || entry.isApiErrorMessage) return [];
  const content = entry.message?.content;
  const blocks = typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? content : [];
  const text = blocks.filter((block) => block?.type === 'text' && typeof block.text === 'string').map((block) => block.text).join('\n');
  if (entry.type === 'assistant') return text.trim() ? [{ who: 'AGENT', text: text.trim() }] : [];
  const { answers } = entry.toolUseResult ?? {};
  if (answers && typeof answers === 'object') return Object.entries(answers).map(([question, answer]) => ({ who: 'USER', text: `[answer to the agent's question "${question}"] ${[answer].flat().join(', ')}` }));
  const answered = blocks.filter((block) => block?.type === 'tool_result').map((block) => answerTo(block, entry.toolUseResult)).find(Boolean);
  if (answered) return answered;
  if ((entry.origin && entry.origin.kind !== 'human') || /^\s*Another Claude session sent a message/.test(text)) return [];
  // A picture is not handed over, but the words next to it may be about it.
  const pictures = blocks.filter((block) => block?.type === 'image').length;
  const own = [pictures ? `[${pictures === 1 ? 'a picture' : `${pictures} pictures`}, not shown here]` : '', personText(text)].filter(Boolean).join('\n');
  return own ? [{ who: 'USER', text: own }] : [];
}

// Whether a message has the form this script knows as a whole: a time, and as its content a text or parts of the known kinds. One that does not is counted,
// not passed over in silence.
function isKnown({ timestamp, message }) {
  if (Number.isNaN(Date.parse(timestamp))) return false;
  if (typeof message?.content === 'string') return true;
  return Array.isArray(message?.content) && message.content.every((block) => (block?.type === 'text' ? typeof block.text === 'string' : /^(?:image|document|.*thinking|.*tool_use|.*tool_result)$/.test(block?.type)));
}

// A chat file as { id, title, messages, entries, skipped }: the messages in the order of time, how many lines are of a conversation, and how many were not understood.
function readChat(file) {
  const chat = { id: file.split(/[\\/]/).at(-1).replace(/\.jsonl$/, ''), title: '', messages: [], entries: 0, skipped: 0 };
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    // Lines of other types are the program's own and are not parsed; one without its end was cut off, whatever its type.
    if (!/"type"\s*:\s*"(?:user|assistant|queued_command|custom-title|ai-title)"/.test(line)) {
      if (line.trim() && !line.trimEnd().endsWith('}')) chat.skipped += 1;
      continue;
    }
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      chat.skipped += 1;
      continue;
    }
    if (entry.type === 'custom-title' || (entry.type === 'ai-title' && !chat.title)) chat.title = String(entry.customTitle ?? entry.aiTitle ?? chat.title);
    if (entry.type === 'attachment') entry = typedMeanwhile(entry) ?? {};
    if (!['user', 'assistant'].includes(entry.type)) continue;
    chat.entries += 1;
    const known = isKnown(entry);
    if (!known) chat.skipped += 1;
    const time = Date.parse(entry.timestamp);
    if (Number.isNaN(time)) continue;
    // The id is that of Claude Code, which a chat continued in another file keeps, with a number for the second answer in one message and on.
    // A message understood in part has an id of its own: it is handed over as far as it goes, and once more when it is understood as a whole.
    const id = `${entry.uuid ?? createHash('sha256').update(line).digest('hex')}${known ? '' : '?'}`;
    for (const [index, message] of messagesOf(entry).entries()) chat.messages.push({ ...message, text: mask(message.text), time, id: index ? `${id}.${index}` : id, branch: entry.gitBranch || 'none' });
  }
  chat.messages.sort((a, b) => a.time - b.time);
  return chat;
}

export function findClaude(base, session, belongs, found) {
  for (const folder of readdirSync(base).sort()) {
    if (!statSync(join(base, folder), { throwIfNoEntry: false })?.isDirectory()) continue;
    for (const name of readdirSync(join(base, folder)).filter((file) => file.endsWith('.jsonl')).sort()) {
      const file = join(base, folder, name);
      try {
        const place = startedIn(file);
        if (!place) found.unknown += 1;
        if (!place) continue;
        if (!belongs(place)) continue;
        const chat = readChat(file);
        if (chat.id === session) found.open += 1;
        else if (chat.messages.length) found.chats.push(chat);
        // One with nothing but commands to the program, such as /clear, is no conversation and no riddle either.
        else if (chat.skipped || !chat.entries) found.silent += 1;
      } catch {
        found.unreadable += 1;
      }
    }
  }
}
