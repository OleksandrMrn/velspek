// Shared by the readers of earlier chats and by the writer of a portion.
const PASTED = 3000;

// What looks like a secret, by the usual forms of keys and by the word before it. It is a net, not a guarantee.
// After a word for a password anything of some length is one; after the other words, which prose has too, only what has a digit or a sign in it.
const SECRETS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /\b(?:sk|pk|rk)[-_](?=[A-Za-z_-]*\d)[A-Za-z0-9_-]{16,}/g,
  /\b(?:gh[pousr]_|github_pat_|glpat-|npm_|xox[a-z]-|AIza|AKIA|ASIA)[A-Za-z0-9_-]{12,}/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]*)?/g,
  /(?<=\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]*:)[^\s@/]+(?=@)/gi,
  /(?<=\bBearer\s+)[A-Za-z0-9._~+/=-]{12,}/g,
  /(?<=(?:password|passwd|пароль)["'`]?\s*[:=]\s*["'`]?)(?!\[secret removed)[^\s"'`,;]{6,}/giu,
  /(?<=(?:secret|token|[_-]pass|pwd|api[ _-]?key|access[ _-]?key|private[ _-]?key|секрет|токен|ключ)["'`]?\s*[:=]\s*["'`]?)(?=[^\s"'`]*[\d!@#$%^&*])[^\s"'`,;]{6,}/giu,
];
const mask = (text) => SECRETS.reduce((left, pattern) => left.replace(pattern, '[secret removed]'), text);

// The two speakers, and what of a person's words needs a mark.
const person = (text) => ({ who: 'USER', text });
const agent = (text) => ({ who: 'AGENT', text });
const answer = (question, reply) => person(`[answer to the agent's question "${question}"] ${reply}`);
const pasted = (text) => `[pasted, not the person's own words: ${text.slice(0, PASTED)}${text.length > PASTED ? ' … cut' : ''}]`;
const pictures = (count) => `[${count === 1 ? 'a picture' : `${count} pictures`}, not shown here]`;

export { agent, answer, mask, pasted, PASTED, person, pictures };
