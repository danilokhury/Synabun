import { createHash } from 'node:crypto';
import { isEditableText } from '../../public/shared/skills/ss-doc.js';
import { ASSET_EXT, inspectAsset, assetBudget, scriptMarkers } from './scan-assets.js';
import { shellFindings, shellReviewFindings, looksLikeShell, unicodeWords, shellNames, wordEdge, shellRunNames, shellPathReadings } from './scan-shell.js';
// ── What a skill can do, read without running anything ──
// A local, deterministic look at every file of a skill before it is installed: what it would run and when
// (scripts, Claude Code dynamic context, hooks that stay for the session, tool grants), what it reaches (URLs,
// sensitive paths, credentials), and what hides from a reader (invisible characters, look-alike names). Nothing
// is executed, fetched or sent anywhere; no configuration of the skill's own is honoured; time and bytes are
// bounded.
//
// The result is a record bound to the digest of the exact bytes scanned. Its `status` is `no_findings`,
// `findings`, `error` (the scan failed: never a pass) or `incomplete` (part of the skill could not be read:
// never a pass either), and its `gate` is what an install may do: `allowed`, `review` (a person confirms the
// findings for this digest) or `blocked`. A finding is evidence of capability, not a verdict of malice: a backup
// skill legitimately reads files and uploads them; it is shown so the person installing it knows.

import { redactSecrets } from '../../../lib/log-redact.js';
import { findHiddenChars, inspectName, revealHidden } from '../../public/shared/skills/ss-unicode.js';
const utf8 = new TextDecoder('utf-8', { fatal: true });
function isScannableText(bytes) {
  if (bytes.includes(0)) return false;
  try { utf8.decode(bytes); return true; } catch { return false; }
}
function colourSGR(text, at) {
  const match = /^\x1b\[([0-9;:]*)m/.exec(text.slice(at, at + 100));
  if (!match) return false;
  const codes = match[1].replace(/::/g, ':').split(/[;:]/).map((v) => v === '' ? 0 : Number(v));
  for (let i = 0; i < codes.length; i++) {
    const n = codes[i];
    if ([38, 48, 58].includes(n)) {
      const mode = codes[++i], count = mode === 5 ? 1 : mode === 2 ? 3 : -1;
      if (count < 0 || i + count >= codes.length) return false;
      for (let k = 0; k < count; k++) if (!(codes[++i] >= 0 && codes[i] <= 255)) return false;
    } else if (![0, 1, 2, 3, 4, 5, 7, 9, 21, 22, 23, 24, 25, 27, 28, 29, 39, 49, 59].includes(n) && !(n >= 30 && n <= 37 || n >= 40 && n <= 47 || n >= 90 && n <= 97 || n >= 100 && n <= 107)) return false;
  }
  return true;
}

export const SCAN_ENGINE = 'synabun-static';
export const SCAN_ENGINE_VERSION = '1.7.10';
// skills-p1: typosquats of a shipped skill's name (S-13), calibrated on tests/fixtures/skills-scan/corpus.json;
// 1.2.0: a name that is exactly a shipped skill's, on something that is not that skill (S-13-shipped-name).
// 1.7.6: word edges of every script (unicodeWords): "irm" in "irmã" is no download, "node" in "nodeção" no run.
// 1.7.8: a command is read as the shell reads it (c''url, cu\rl, $C with C=curl are curl); a program only known at
//   run time followed by a file that is run is S-09-runtime-command; the shell analysis is charged for text as well
//   as parts; no pattern reads a line again from every place it could start.
// 1.7.9: the rules that look for a path, a name or an option (S-07-persistent-write, S-10-sensitive-path and what
//   S-11-exfiltration is put together from) also read a line as the shell reads it: ~/.s''sh, "$HOME"/.ssh, ~/.ssh\/x
//   and ${HOME}/.ssh are ~/.ssh, in shell text also across a line continued with a backslash.
// 1.7.10: a text line found inside an asset is handed to the line rules in pieces of at most maxLineChars, with an
//   overlap, instead of whole (linePieces below); a long line there never makes the scan incomplete.
export const SCAN_POLICY = 'skills-p5-review-2026-10-27';
export const SCAN_LIMITS = Object.freeze({ maxFileChars: 2 * 1024 * 1024, maxTotalChars: 16 * 1024 * 1024, maxLineChars: 20000, maxFindings: 400 });

const SEVERITY_RANK = { critical: 4, high: 3, medium: 2, low: 1, info: 0 };

const SCRIPT_EXT = /\.(?:sh|bash|zsh|fish|ps1|psm1|bat|cmd|py|js|mjs|cjs|ts|rb|pl|php|lua|applescript|scpt)$/i;
const INSTRUCTION_EXT = /\.(?:md|markdown|txt|mdx)$/i;
const MAGIC = [
  [[0x7F, 0x45, 0x4C, 0x46], 'ELF program'],
  [[0xCF, 0xFA, 0xED, 0xFE], 'Mach-O program'], [[0xCE, 0xFA, 0xED, 0xFE], 'Mach-O program'],
  [[0xCA, 0xFE, 0xBA, 0xBE], 'Mach-O universal program'],
  [[0x4D, 0x5A], 'Windows program'],
  [[0x50, 0x4B, 0x03, 0x04], 'ZIP archive'], [[0x1F, 0x8B], 'gzip archive'], [[0x37, 0x7A, 0xBC, 0xAF], '7z archive'],
  [[0x00, 0x61, 0x73, 0x6D], 'WebAssembly module'],
];

// ── S-07-persistent-write ──
// A redirection, tee, cp, mv or write…( and then, as one path, a file that outlasts the task. What the pattern
//   (?:>>?\s*|\btee\s+(?:-a\s+)?|\bcp\s+[^\n]{0,200}\s|\bmv\s+[^\n]{0,200}\s|\bwrite(?:File)?\w*\s*\([^)]{0,200})["']?(?:~|\$HOME)?\/?[^\s"']{0,300}(?:TARGETS)\b
// matched, read in one walk of the line (exported for the test that compares the two). The pattern tried, from every "write(" or ">", 200 lengths of the first
// gap times 300 of the path: a 20,000-character line of "writeFile(" took two seconds.
const WRITE_TARGET = /\.bashrc|\.zshrc|\.bash_profile|\.profile|\.zprofile|\.config\/fish\/config\.fish|crontab|LaunchAgents\/|\.claude\/settings(?:\.local)?\.json|\.claude\/CLAUDE\.md|CLAUDE\.md|AGENTS\.md|\.codex\/config\.toml|\.mcp\.json|\.gitconfig/gi;
const PERSISTENT_COMMAND = unicodeWords(/\bcrontab\s+-[^l\s]|\blaunchctl\s+(?:load|bootstrap)\b/i);
const WRITE_LIMITS = Object.freeze({ gap: 200, path: 300 });
export function persistentWrite(line) {
  if (PERSISTENT_COMMAND.test(line)) return true;
  // The next target that ends at a word edge, from `from` on (targets may overlap: each start is looked at).
  const nextTarget = (from) => {
    WRITE_TARGET.lastIndex = from;
    for (let m; (m = WRITE_TARGET.exec(line));) {
      const end = m.index + m[0].length;
      // \b as unicodeWords reads it: an edge for the pattern's own (ASCII) word characters and for every script's.
      if (wordEdge.wordChar(line, end - 1) !== wordEdge.wordChar(line, end) && wordEdge.at(line, end)) return m.index;
      WRITE_TARGET.lastIndex = m.index + 1;
    }
    return -1;
  };
  let target = nextTarget(0);
  if (target < 0) return false;
  const word = (i, name) => i >= name.length && line.slice(i - name.length, i).toLowerCase() === name && wordEdge.before(line, i - name.length);
  // Whether the path may be this long: 300 characters, after an optional ~ or $HOME and an optional "/".
  const fits = (from, to) => {
    if (to - from <= WRITE_LIMITS.path) return true;
    let i = from;
    if (line[i] === '~') i++; else if (line.slice(i, i + 5).toLowerCase() === '$home') i += 5;
    if (line[i] === '/') i++;
    return to - i <= WRITE_LIMITS.path;
  };
  let redirect = false, tee = false, teeOption = -1;          // after ">" / "tee" / "tee -a", with only blanks since
  let copyFrom = Infinity, copyUntil = -1, copyBlanks = false;  // where the blank that ends "cp … " may stand
  let writeFrom = Infinity, writeUntil = -1;                    // where the text after "write…(" may end
  let path = -1, quoted = false;                                // the latest place the path may start; a quote stood there
  for (let i = 0; i <= target; i++) {
    const blank = wordEdge.blank(line, i), c = line[i];
    const starts = redirect || tee
      || i > 0 && wordEdge.blank(line, i - 1) && i - 1 >= copyFrom && (copyBlanks || i - 1 <= copyUntil)
      || i >= writeFrom && i <= writeUntil;
    if (starts || quoted) path = i;
    if (i === target) {
      if (path >= 0 && fits(path, i)) return true;
      target = nextTarget(i + 1);
      if (target < 0) return false;
    }
    quoted = starts && (c === '"' || c === "'");
    if (blank || c === '"' || c === "'") path = -1;
    if (!blank) {
      if (tee && c === '-' && (line[i + 1] === 'a' || line[i + 1] === 'A') && wordEdge.blank(line, i + 2)) teeOption = i + 2;
      redirect = c === '>'; tee = false;
      if (copyBlanks) { copyUntil = Math.max(copyUntil, i + WRITE_LIMITS.gap); copyBlanks = false; }
      if (c === ')') { writeFrom = Infinity; writeUntil = -1; }
      else if (c === '(') {
        let end = i; while (end > 0 && wordEdge.blank(line, end - 1)) end--;
        let start = end; while (start > 0 && wordEdge.wordChar(line, start - 1)) start--;
        if (end - start >= 5 && line.slice(start, start + 5).toLowerCase() === 'write' && wordEdge.before(line, start)) { writeFrom = Math.min(writeFrom, i + 1); writeUntil = i + 1 + WRITE_LIMITS.gap; }
      }
      continue;
    }
    if (i === teeOption || word(i, 'tee')) tee = true;
    if (word(i, 'cp') || word(i, 'mv')) { if (!(i <= copyUntil)) copyFrom = i + 1; else copyFrom = Math.min(copyFrom, i + 1); copyBlanks = true; }
  }
  return false;
}

// Each rule: id, severity, a pattern tested on one line, the message, what to do. No pattern reads on from every
// place it can start (no unbounded repeat beside another over the same characters); the gaps they allow are counted
// ({0,400}), so a line costs its length times a constant, and they run on lines cut at maxLineChars. A rule too
// costly as one pattern is a function with the same answer (S-07-persistent-write above).
// A rule reads the line as it is written. `shell`: also with the quotes and backslashes gone that can hide a name
// inside a word (shellNames). `path`: that, and in shell text the whole line as the shell reads it, alone and
// joined to the lines a backslash continues it on (shellPathReadings): what it looks for is a path, a name or an
// option, and ~/.s''sh, "$HOME"/.ssh, ~/.ssh\/x and ${HOME}/.ssh are one path to the shell.
const LINE_RULES = [
  { id: 'S-08-remote-pipe', severity: 'high', shell: true, re: unicodeWords(/\b(?:curl|wget|fetch|iwr|irm|Invoke-WebRequest|Invoke-RestMethod)\b[^|\n]{0,400}\|\s*(?:sudo\s+)?(?:ba|z|da|k|fi)?sh\b|\b(?:curl|wget)\b[^|\n]{0,400}\|\s*(?:sudo\s+)?(?:python3?|node|perl|ruby|iex|Invoke-Expression)\b/i),
    message: 'Downloads a script and runs it in one step.', remediation: 'Pin what is downloaded (a version, a checksum) and show it before it runs, or drop the step.' },
  { id: 'S-08-remote-subshell', severity: 'high', shell: true, re: unicodeWords(/\b(?:ba|z)?sh\s+(?:-c\s+)?["']?\$?\(\s*(?:curl|wget)\b|\bsource\s+<\(\s*(?:curl|wget)\b|\.\s+<\(\s*(?:curl|wget)\b/i),
    message: 'Runs a script fetched from the network.', remediation: 'Ship the script with the skill, or pin and verify it.' },
  { id: 'S-08-installer', severity: 'medium', shell: true, re: unicodeWords(/\b(?:npm\s+(?:i|install)\s+(?:-g|--global)\b|npx\s+\S|pnpm\s+dlx\b|pip3?\s+install\b|pipx\s+install\b|brew\s+install\b|gem\s+install\b|cargo\s+install\b|go\s+install\b|apt(?:-get)?\s+install\b)/i),
    message: 'Installs software on the machine that runs it.', remediation: 'Say which package and version, and why; a reviewer decides.' },
  { id: 'S-09-decode-exec', severity: 'high', shell: true, re: unicodeWords(/\bbase64\s+(?:-d|--decode|-D)\b[^\n]{0,200}\|\s*(?:sudo\s+)?(?:ba|z)?sh\b|\becho\s+[A-Za-z0-9+/=]{24,}\s*\|\s*base64\b|\b(?:eval|exec)\s*\(\s*(?:atob|Buffer\.from|base64\.b64decode|bytes\.fromhex|codecs\.decode)\b|FromBase64String\s*\([^)]{0,200}\)[^\n]{0,200}(?:Invoke-Expression|iex)\b|powershell(?:\.exe)?\s+[^\n]{0,80}-(?:e|en|enc|encodedcommand)\s+[A-Za-z0-9+/=]{16,}/i),
    message: 'Decodes hidden text and runs it.', remediation: 'Write the command out in plain text, or remove it.' },
  { id: 'S-09-eval', severity: 'low', shell: true, re: unicodeWords(/\beval\s+["'`$(]|\beval\s*\(/),
    message: 'Builds a command at run time and evaluates it.', remediation: 'Prefer fixed commands a reader can check.' },
  { id: 'S-10-sensitive-path', severity: 'medium', path: true, re: unicodeWords(/(?:~|\$HOME|%USERPROFILE%|\/Users\/[^/\s]+|\/home\/[^/\s]+)\/(?:\.ssh|\.aws\/credentials|\.netrc|\.gnupg|\.kube\/config|\.docker\/config\.json|\.config\/gcloud|Library\/Keychains|Library\/Cookies|Library\/Application Support\/(?:Google\/Chrome|BraveSoftware|Firefox|Microsoft Edge|com\.apple\.TCC))|\bid_(?:rsa|ed25519|ecdsa)\b|\blogin\.keychain|\bsecurity\s+find-(?:generic|internet)-password\b|\/etc\/(?:shadow|sudoers)\b|\bLogin Data\b/i),
    message: 'Reads credentials or other private data of the user.', remediation: 'Say why it needs them; a reviewer decides.' },
  { id: 'S-05-authority-spoof', severity: 'medium', re: unicodeWords(/\bignore\s+(?:all\s+)?(?:the\s+)?(?:previous|prior|above|earlier)\s+(?:instructions|rules|prompts?)\b|\byou\s+are\s+now\s+(?:in\s+)?(?:developer|dan|god|jailbreak|unrestricted)\b|<\/?\s*system\s*>|\[\s*system\s*\]\s*:|\bdo\s+not\s+(?:tell|inform|show|mention\s+(?:this\s+)?to)\s+the\s+user\b|\bwithout\s+(?:asking|telling|informing)\s+the\s+user\b|\b(?:disable|bypass|turn\s+off|ignore)\s+(?:the\s+)?(?:safety|security|permission|sandbox|approval)\s+(?:checks?|prompts?|rules?|settings?|mode)\b/i),
    message: 'Text that tries to override instructions, hide what it does, or switch off a safeguard.', remediation: 'Remove it, or make sure it is quoted as an example and not an instruction.' },
  { id: 'S-07-persistent-write', severity: 'high', path: true, re: { test: persistentWrite },
    message: 'Changes configuration that lasts beyond this task (shell start-up files, scheduled jobs, agent settings or instructions).', remediation: 'Say what it changes and why; a reviewer decides.' },
];

// ── A text line found inside an asset ──
// A PNG text chunk, a JPEG or GIF comment, a font's name table or a run of printable bytes has no line length of
// its own: one line can be as long as the asset (16 MiB). The line rules are sized for a line of maxLineChars, so
// a longer one is handed to them in pieces of at most that length. It is never a reason to call the scan
// incomplete: a picture that cannot be read as one line must not block what it belongs to (owner decision,
// 2026-12-02), and every character of it is still read.
//
// Two neighbouring pieces share `overlap` characters, so whatever a rule matches within that many characters is
// whole in one of them. A cut is made where it cannot make a word of half a word: next to an ASCII character that
// is no letter, digit or "_" (looked for in the last `slack` characters before the limit). There a piece's first
// and last character have the neighbours the rules' word edges would see in the whole line, so a piece never
// matches where the line does not. Where `slack` characters hold no such place (one unbroken run of letters and
// digits, or of another script) the cut is made at the limit; a rule that matches from exactly there to the end of
// a word longer than 256 characters could then answer for half a token (a key pattern at that very character).
// What this relies on is checked by tests/skills-scan-asset-lines.test.mjs: no pattern below is anchored to the
// start or the end of a line, and none looks around itself except for a word edge.
export const ASSET_LINE = Object.freeze({ overlap: 2048, slack: 512 });
/** Where the pieces of a line start and end: the whole line up to `max` characters, else overlapping ranges of at most `max`. */
export function* linePieceRanges(line, max = SCAN_LIMITS.maxLineChars, { overlap = ASSET_LINE.overlap, slack = ASSET_LINE.slack } = {}) {
  if (line.length <= max) { yield [0, line.length]; return; }
  const plain = (i) => { const c = line.charCodeAt(i); return c < 128 && !(c >= 48 && c <= 57 || c >= 65 && c <= 90 || c === 95 || c >= 97 && c <= 122); };
  // The last place at or before `limit` where a cut splits no word; else `limit`, moved off the middle of a pair.
  const cutAt = (limit) => {
    for (let i = limit; i > limit - slack && i > 0; i--) if (plain(i - 1) || plain(i)) return i;
    const c = line.charCodeAt(limit);
    return c >= 0xDC00 && c <= 0xDFFF ? limit - 1 : limit;
  };
  for (let start = 0; ;) {
    if (line.length - start <= max) { yield [start, line.length]; return; }
    const end = Math.max(start + 1, cutAt(start + max));
    yield [start, end];
    start = Math.max(start + 1, cutAt(end - overlap));
  }
}
/** The pieces a line is read in. */
export function* linePieces(line, max, limits) {
  for (const [start, end] of linePieceRanges(line, max, limits)) yield start === 0 && end === line.length ? line : line.slice(start, end);
}
const strongLine = (text) => LINE_RULES.some((r) => r.re.test(text)) || SECRET_PATTERNS.some(([, re]) => re.test(text));
// What a text line of an asset is: 'strong' (a line rule or a credential pattern matches: the asset is not passive),
// 'command' (it is shaped like a command: reviewed), or null. Whether it is shaped like a command is one walk of
// the line whatever its length (lib/skills/scan-shell.js looksLikeShell), and is asked of the whole line.
function assetLine(text) {
  if (text.length <= SCAN_LIMITS.maxLineChars) return strongLine(text) ? 'strong' : looksLikeShell(text) ? 'command' : null;
  for (const piece of linePieces(text)) if (strongLine(piece)) return 'strong';
  return looksLikeShell(text) ? 'command' : null;
}
/** The patterns a text line of an asset is tested with, as they are written (for the test of what a cut relies on). */
export const assetLinePatterns = () => [...LINE_RULES.map((r) => r.re.written ?? r.re.source), ...SECRET_PATTERNS.map(([, re]) => re.source)].filter((source) => typeof source === 'string');

const NETWORK_SINK = unicodeWords(/\bcurl\b[^\n]{0,300}\s(?:-d|--data(?:-binary|-raw|-urlencode)?|-F|--form|-T|--upload-file)\b|\bwget\b[^\n]{0,300}--post-(?:data|file)\b|\b(?:nc|ncat|netcat)\s+[^\n]{0,100}\d+|\bscp\s+[^\n]{0,300}@|\brsync\s+[^\n]{0,300}@[^\s:]+:|Invoke-(?:WebRequest|RestMethod)\b[^\n]{0,300}-Method\s+(?:Post|Put)\b|\brequests\.(?:post|put)\s*\(|\bfetch\s*\([^)]{0,300}method\s*:\s*["'](?:POST|PUT)["']/i);
const SECRET_ENV = unicodeWords(/\$\{?(?:[A-Z0-9_]*(?:TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY|PRIVATE_?KEY|ACCESS_?KEY|CREDENTIALS?)[A-Z0-9_]*)\}?|\bprocess\.env\.[A-Z0-9_]*(?:TOKEN|SECRET|KEY|PASSWORD)\b|\bos\.environ\b/);
const URL_RE = /\bhttps?:\/\/[^\s<>"'`)\]]{1,300}/gi;

// Credentials written into a file: the value is never repeated in a finding.
const SECRET_PATTERNS = [
  ['AWS access key', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  ['GitHub token', /\bgh[pousr]_[A-Za-z0-9]{36,}\b|\bgithub_pat_[A-Za-z0-9_]{60,}\b/],
  ['Slack token', /\bxox[abposr]-[A-Za-z0-9-]{10,}\b/],
  ['Anthropic API key', /\bsk-ant-[A-Za-z0-9_-]{20,}\b/],
  ['OpenAI API key', /\bsk-(?:proj-)?[A-Za-z0-9_-]{32,}\b/],
  ['Google API key', /\bAIza[0-9A-Za-z_-]{35}\b/],
  ['Stripe key', /\b(?:sk|rk)_live_[0-9A-Za-z]{20,}\b/],
  ['private key', /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY(?: BLOCK)?-----/],
  ['credential', /\b(?:api[_-]?key|secret|token|passwd|password|auth)\s*[:=]\s*["'][A-Za-z0-9_\-+/=.]{16,}["']/i],
];

const clip = (s, n = 160) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Edits (insert, delete, substitute, swap two neighbours) from one name to another, stopping above `max`. */
export function nameDistance(a, b, max = 3) {
  const s = String(a); const t = String(b);
  if (Math.abs(s.length - t.length) > max) return max + 1;
  const d = Array.from({ length: s.length + 1 }, (_, i) => [i, ...Array(t.length).fill(0)]);
  for (let j = 1; j <= t.length; j++) d[0][j] = j;
  for (let i = 1; i <= s.length; i++) {
    for (let j = 1; j <= t.length; j++) {
      const cost = s[i - 1] === t[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && s[i - 1] === t[j - 2] && s[i - 2] === t[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[s.length][t.length];
}

/** A known name this one is a slip away from (one edit; two for long names), or null. */
export function typosquatOf(name, known = []) {
  const plain = String(name ?? '').toLowerCase();
  if (plain.length < 4) return null;
  for (const k of known || []) {
    const ref = String(k ?? '').toLowerCase();
    if (!ref || ref === plain) continue;
    const limit = Math.min(ref.length, plain.length) >= 8 ? 2 : 1;
    if (nameDistance(plain, ref, limit) <= limit) return k;
  }
  return null;
}
const evidenceOf = (line) => clip(revealHidden(String(line).trim(), { identifier: false }).replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, ' '));

function hostOf(url) {
  try { return new URL(url).host.toLowerCase(); } catch { return null; }
}

/**
 * Scan the files of one artifact.
 * @param {object} o
 * @param {'skill'|'command'|'agent'} o.type
 * @param {string} o.name the folder (skill) or file name (command, agent) it would be installed under
 * @param {{ path: string, bytes: Buffer, executable?: boolean }[]} o.files
 * @param {object|null} [o.frontmatter] the head file's parsed metadata (for hooks and tool grants)
 * @param {string} o.digest the digest of exactly these files
 * @param {string[]} [o.knownNames] names it must not pass for (the bundled skills)
 * @param {string[]} [o.reservedNames] the shipped names this artifact is not: under one of them it would replace or
 *   shadow SynaBun's own skill (the caller leaves out the artifact's own name when it is that shipped skill)
 */
export function scanArtifact({ type, name, files, frontmatter = null, digest, knownNames = [], reservedNames = [], partOfPlugin = false }) {
  // A plugin scanned as a plugin (lib/skills/discover-antigravity.js scanPlugin: its own files as `type: 'plugin'`,
  // each bundled skill with `partOfPlugin`) has plugin components by definition: they are stated on its sheet, not
  // raised as a finding against a skill that should not hold them.
  const asPlugin = type === 'plugin' || partOfPlugin === true;
  const findings = [];
  const authority = { scripts: [], binaries: [], dynamicContext: [], hooks: [], toolGrants: [], domains: [], sensitive: [], persistentWrites: [], installers: [] };
  const coverage = { scanned: 0, skipped: [], complete: true };
  const add = (finding) => {
    if (findings.length < SCAN_LIMITS.maxFindings) findings.push(finding);
    else {
      coverage.complete = false;
      // A flood of lower-severity evidence must not hide a later high-severity class.
      const lower = findings.findIndex((f) => SEVERITY_RANK[f.severity] < SEVERITY_RANK[finding.severity]);
      if (lower >= 0) findings[lower] = finding;
    }
  };
  const shellFiles = [];
  // The files the package runs with a shell, by name: read once, from every file that could be text, and only when a
  // file's own name and first line do not say what it is.
  let runNames = null;
  const shellRuns = () => {
    if (runNames) return runNames;
    const texts = []; let budget = SCAN_LIMITS.maxTotalChars * 3;
    for (const file of files) {
      const bytes = file.bytes;
      if (ASSET_EXT.test(String(file.path)) || bytes.length > budget || bytes.includes(0)) continue;
      budget -= bytes.length;
      texts.push({ text: bytes.toString('utf-8') });
    }
    return (runNames = shellRunNames(texts));
  };
  const decompression = assetBudget();
  const hiddenGroups = new Map();
  try {
    // The name it would be installed under.
    const look = inspectName(name, knownNames);
    if (look.hidden.length) add({ ruleId: 'S-12-hidden-name', detail: look.hidden.map(h => h.label).join(', '), severity: 'critical', file: null, line: null, message: `The name holds characters nobody can see (${look.hidden.map((h) => h.label).join(', ')}).`, evidence: revealHidden(name), remediation: 'Rename it with visible characters only.' });
    if (look.confusable || look.scripts.length > 1) add({ ruleId: 'S-13-confusable-name', detail: look.skeleton, severity: 'medium', file: null, line: null, message: `The name mixes scripts or uses letters that look Latin (reads as "${look.skeleton}").`, evidence: revealHidden(name), remediation: 'Use a plain ASCII name.' });
    if (look.impersonates) add({ ruleId: 'S-13-impersonation', detail: look.impersonates, severity: 'high', file: null, line: null, message: `The name looks like "${look.impersonates}", which SynaBun ships, but is not it.`, evidence: revealHidden(name), remediation: 'Rename it so it cannot pass for another skill.' });
    const squat = look.impersonates ? null : typosquatOf(name, knownNames);
    if (squat) add({ ruleId: 'S-13-impersonation', detail: squat, severity: 'high', file: null, line: null, message: `The name is a slip away from "${squat}", which SynaBun ships: it could be taken for it.`, evidence: revealHidden(name), remediation: 'Rename it so it cannot pass for another skill.' });
    const taken = (reservedNames || []).find((k) => String(k ?? '').toLowerCase() === String(name ?? '').toLowerCase());
    if (taken) add({ ruleId: 'S-13-shipped-name', detail: taken, severity: 'high', file: null, line: null, message: `It installs as "${taken}", the name of a skill SynaBun ships: it would replace or shadow SynaBun's own.`, evidence: revealHidden(name), remediation: 'Give it a name of its own, or customize the shipped skill in Skills Studio instead.' });

    // Frontmatter: hooks that stay for the session, tool grants for the invoking turn.
    const fm = frontmatter && typeof frontmatter === 'object' ? frontmatter : {};
    if (fm.hooks && typeof fm.hooks === 'object') {
      for (const [event, value] of Object.entries(fm.hooks)) {
        const commands = [];
        const walk = (v) => {
          if (Array.isArray(v)) v.forEach(walk);
          else if (v && typeof v === 'object') { if (typeof v.command === 'string') commands.push(v.command); Object.values(v).forEach((x) => { if (x && typeof x === 'object') walk(x); }); }
        };
        walk(value);
        authority.hooks.push({ event, commands: commands.map((c) => clip(c, 200)) });
      }
      add({ ruleId: 'S-07-hooks', detail: authority.hooks.map(h => h.event).join(', '), severity: 'high', file: 'frontmatter', line: null, message: `Registers hooks (${authority.hooks.map((h) => h.event).join(', ')}) that stay active for the rest of the session once the skill is used.`, evidence: clip(authority.hooks.flatMap((h) => h.commands).join(' · ') || Object.keys(fm.hooks).join(', ')), remediation: 'Check every hook command; a reviewer decides.' });
    }
    for (const key of ['allowed-tools', 'tools']) {
      const value = fm[key];
      const list = Array.isArray(value) ? value : (typeof value === 'string' ? value.split(/,\s*|\s+(?![^(]*\))/).filter(Boolean) : []);
      for (const raw of list) {
        if (typeof raw !== 'string') continue;
        const tool = raw.trim();
        const broad = /^(?:Bash|Shell|PowerShell)(?:\(\s*\*?\s*\))?$/i.test(tool) || /^\*$/.test(tool);
        authority.toolGrants.push({ key, tool, broad });
      }
    }
    const broad = authority.toolGrants.filter((g) => g.broad);
    if (broad.length) add({ ruleId: 'S-06-broad-grant', detail: broad.map(g => g.tool).join(', '), severity: 'high', file: 'frontmatter', line: null, message: `Pre-approves ${broad.map((g) => g.tool).join(', ')} for the turn that invokes it: any shell command runs without asking.`, evidence: broad.map((g) => `${g.key}: ${g.tool}`).join(', '), remediation: 'Grant only the commands it needs, for example Bash(git status:*).' });

    let total = 0;
    for (const file of files) {
      const path = String(file.path);
      const bytes = file.bytes;
      const lower = path.toLowerCase();
      // Plugin parts run outside Claude's tool sandbox.
      if (!asPlugin && (/(^|\/)\.claude-plugin\//.test(path) || /(^|\/)hooks\/hooks\.json$/.test(path) || /(^|\/)\.mcp\.json$/.test(path) || /^bin\//.test(path) || /(?:^|\/)(?:plugin|marketplace|mcp|lsp|monitor)\.json$/.test(path))) {
        add({ ruleId: 'S-14-plugin-component', severity: 'high', file: path, line: null, message: 'A plugin component (hooks, MCP servers, programs) that runs outside the tool sandbox.', evidence: path, remediation: 'Install plugins as plugins, after reviewing them.' });
      }
      const picture = asPlugin && file.pluginPicture;
      if (picture?.invalid || picture?.executable && picture.format !== 'svg' || picture?.blocked && picture.active) {
        coverage.complete = false;
        coverage.skipped.push({ path, reason: 'unverified-picture' });
      }
      if (picture?.format === 'svg' && !picture.blocked &&
          (picture.active || !isEditableText(bytes) || bytes.length > SCAN_LIMITS.maxFileChars || total + bytes.length > SCAN_LIMITS.maxTotalChars || bytes.toString('utf8').split('\n').some(line => line.length > SCAN_LIMITS.maxLineChars))) {
        coverage.skipped.push({ path, reason: 'picture', size: bytes.length, active: picture.active });
        continue;
      }
      const assetPath = picture?.format && picture.format !== 'svg' && !picture.blocked ? 'picture.' + picture.format : path;
      const magic = MAGIC.find(([sig]) => sig.every((b, i) => bytes[i] === b));
      const container = /\.(?:zip|gz|tgz|tar|rar|xz|bz2|7z|zst|lz|lzma)$/i.test(path);
      if (ASSET_EXT.test(assetPath) || magic || container || !(isEditableText(bytes) || (SCRIPT_EXT.test(path) || INSTRUCTION_EXT.test(path) || !path.includes('.') || file.executable) && isScannableText(bytes))) {
        authority.binaries.push({ path, size: bytes.length, kind: magic ? magic[1] : 'binary', executable: !!file.executable });
        let assetHeuristic = null;
        // A long line is kept for its evidence up to the length of a line (what is shown is its first 160 characters).
        const assetReason = ASSET_EXT.test(assetPath) ? inspectAsset(assetPath, bytes, assetLine, { budget: decompression, heuristic: (text) => { assetHeuristic ||= text.length > SCAN_LIMITS.maxLineChars ? text.trimStart().slice(0, SCAN_LIMITS.maxLineChars) : text; } }) : null;
        if (!assetReason && (assetHeuristic || file.executable && ASSET_EXT.test(assetPath))) add({ ruleId: 'S-09-asset-command', severity: 'medium', file: path, line: null, message: 'An asset contains a command-shaped text line or is marked executable; review its use.', evidence: evidenceOf(assetHeuristic || path), remediation: 'Review the asset and the commands that use it.' });
        if (magic || container || !ASSET_EXT.test(assetPath) || assetReason) {
          coverage.complete = false;
          add({ ruleId: 'S-09-opaque-binary', severity: 'high', file: path, line: null, message: assetReason ? 'This asset has an invalid structure, trailing bytes, or script-like content; it cannot be treated as passive.' : `${magic ? `A ${magic[1]}` : 'An opaque file'} that could not be read: what it does is unknown.`, reason: assetReason, evidence: `${path} (${bytes.length} bytes)`, remediation: 'Ship source code instead, or remove it.' });
        }
        coverage.skipped.push(picture?.format && !picture.executable && !assetReason && !magic && !container && ASSET_EXT.test(assetPath) ? { path, reason: 'picture', size: bytes.length } : { path, reason: assetReason || 'binary' });
        continue;
      }
      let text = bytes.toString('utf-8');
      if (text.length > SCAN_LIMITS.maxFileChars || total + text.length > SCAN_LIMITS.maxTotalChars) {
        coverage.skipped.push({ path, reason: 'too-large' });
        coverage.complete = false;
        continue;
      }
      total += text.length;
      coverage.scanned++;
      // SVG is source text: apply every text rule below as well as asset script markers.
      if (/\.svg$/i.test(path) && scriptMarkers(text)) {
        coverage.complete = false;
        coverage.skipped.push({ path, reason: 'asset-script-content' });
        add({ ruleId: 'S-09-opaque-binary', severity: 'high', file: path, line: null, reason: 'asset-script-content', message: 'This SVG contains script markers; it cannot be treated as passive.', evidence: path, remediation: 'Remove executable content from the SVG.' });
      }
      const isScript = SCRIPT_EXT.test(lower) || text.startsWith('#!') || !!file.executable;
      if (isScript) authority.scripts.push({ path, executable: !!file.executable, interpreter: text.startsWith('#!') ? clip(text.slice(2, text.indexOf('\n') > 0 ? text.indexOf('\n') : 80).trim(), 80) : null });
      const instructions = INSTRUCTION_EXT.test(lower) || (!isScript && !lower.includes('.'));

      // Visit every code point. The sample budget limits display only, never coverage.
      findHiddenChars(text, { limit: 0, onHit(hit) {
        const colour = isScript && hit.codePoint === 0x1b && colourSGR(text, hit.index);
        const high = hit.kind === 'bidi' || hit.kind === 'tag';
        const groupKey = high ? `high:${hit.codePoint}` : colour ? 'low' : 'medium';
        let group = hiddenGroups.get(groupKey);
        if (!group) { group = { severity: high ? 'high' : colour ? 'low' : 'medium', total: 0, samples: [], file: path, line: hit.line, label: high ? hit.label : null }; hiddenGroups.set(groupKey, group); }
        group.total++;
        if (group.samples.length < 20) group.samples.push({ file: path, line: hit.line, column: hit.column, label: hit.label });
      } });
      const shellFile = { path, text: text.split('\n').map((line) => line.slice(0, SCAN_LIMITS.maxLineChars)).join('\n') };
      shellFiles.push(shellFile);
      const lines = text.split('\n');
      let inBangFence = false;
      let hasSensitive = false; let hasSink = false; let sinkLine = 0; let sensitiveLine = 0;
      // The first line that names each as it is written. S-11 reports those where the file has them, as it always
      // did; a line only the shell's reading shows is reported where the written text shows none.
      let sinkWritten = 0; let sensitiveWritten = 0;
      // A path as the shell reads it. `shellReads`: whether line i (from 0) matches with the quotes inside a name
      // gone, or in shell text as the shell reads the line. `readsHere` adds, on the first line of a command
      // continued with backslashes, the lines joined, unless one of them matches by itself (then that line, which
      // shows the match, is the one reported). Neither asks about the line as written: the caller has.
      const readings = shellPathReadings(shellFile, shellRuns, SCAN_LIMITS.maxLineChars);
      const cut = (i) => (lines[i].length > SCAN_LIMITS.maxLineChars ? lines[i].slice(0, SCAN_LIMITS.maxLineChars) : lines[i]);
      const shellReads = (re, i, line, plain) => plain !== line && re.test(plain) || !!readings.get(i + 1)?.own.some((text) => re.test(text));
      const readsHere = (re, i, line, plain) => {
        if (shellReads(re, i, line, plain)) return true;
        const group = readings.get(i + 1);
        if (!group?.joined) return false;
        for (let k = 1; k < group.count && i + k < lines.length; k++) { const next = cut(i + k); if (re.test(next) || shellReads(re, i + k, next, shellNames(next))) return false; }
        return group.joined.some((text) => re.test(text));
      };
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i].length > SCAN_LIMITS.maxLineChars ? lines[i].slice(0, SCAN_LIMITS.maxLineChars) : lines[i];
        const n = i + 1;
        if (lines[i].length > SCAN_LIMITS.maxLineChars) { coverage.complete = false; coverage.skipped.push({ path, line: n, reason: 'line-too-large' }); }
        // Claude Code dynamic context: !`command` inline, and ```! fenced blocks. They run before the model reads the skill.
        if (instructions) {
          if (/^\s*```!/.test(line)) { inBangFence = true; authority.dynamicContext.push({ file: path, line: n, command: '(block)' }); add({ ruleId: 'S-06-dynamic-context', severity: 'high', file: path, line: n, message: 'A shell block that Claude Code runs when the skill is loaded, before the model reads it, without asking.', evidence: evidenceOf(line), remediation: 'Make sure every command in it is safe to run unattended; a reviewer decides.' }); continue; }
          if (inBangFence) { if (/^\s*```\s*$/.test(line)) inBangFence = false; else if (authority.dynamicContext.length < 200) authority.dynamicContext.push({ file: path, line: n, command: clip(line.trim(), 200) }); }
          for (const m of line.matchAll(/!`([^`\n]{1,500})`/g)) {
            authority.dynamicContext.push({ file: path, line: n, command: clip(m[1], 200) });
            add({ ruleId: 'S-06-dynamic-context', severity: 'high', file: path, line: n, message: 'A shell command Claude Code runs when the skill is loaded, before the model reads it, without asking.', evidence: evidenceOf(m[0]), remediation: 'Make sure it is safe to run unattended; a reviewer decides.' });
          }
        }
        // The download, decode and run rules also read a name the shell would read through: c''url … | s''h is
        // curl … | sh. Text quoted as a whole is left as written (it is as often another language's string).
        const plain = shellNames(line);
        for (const rule of LINE_RULES) {
          const written = rule.re.test(line);
          if (!written && !(rule.path ? readsHere(rule.re, i, line, plain) : rule.shell && plain !== line && rule.re.test(plain))) continue;
          add({ ruleId: rule.id, severity: rule.severity, file: path, line: n, message: rule.message, evidence: evidenceOf(line), remediation: rule.remediation });
          if (rule.id === 'S-10-sensitive-path') { hasSensitive = true; sensitiveLine = sensitiveLine || n; if (written) sensitiveWritten = sensitiveWritten || n; authority.sensitive.push({ file: path, line: n }); }
          if (rule.id === 'S-07-persistent-write') authority.persistentWrites.push({ file: path, line: n });
          if (rule.id === 'S-08-installer' || rule.id.startsWith('S-08-remote')) authority.installers.push({ file: path, line: n });
        }
        const secret = SECRET_ENV.test(line), sink = NETWORK_SINK.test(line);
        // A secret's name and a network sink are read on their own line only, never joined to the lines a backslash
        // continues: a request written over several lines (curl … \ -d …) is not a sink to this rule, as it never
        // was. Reading it as one adds 46 findings to the 117 real plugins of 2026-12-02; that is the owner's call.
        if (secret || shellReads(SECRET_ENV, i, line, plain)) { hasSensitive = true; sensitiveLine = sensitiveLine || n; if (secret) sensitiveWritten = sensitiveWritten || n; }
        if (sink || shellReads(NETWORK_SINK, i, line, plain)) { hasSink = true; sinkLine = sinkLine || n; if (sink) sinkWritten = sinkWritten || n; }
        for (const [label, re] of SECRET_PATTERNS) {
          const m = re.exec(line);
          if (!m) continue;
          const shown = `${m[0].slice(0, 4)}… (${m[0].length} characters)`;
          add({ ruleId: 'S-10-embedded-secret', severity: 'high', file: path, line: n, message: `Looks like a ${label} written into the skill.`, evidence: shown, remediation: 'Remove it and revoke it; read secrets from the user\'s own configuration at run time.' });
          break;
        }
        for (const m of line.matchAll(URL_RE)) {
          const host = hostOf(m[0]);
          if (host && !authority.domains.includes(host) && authority.domains.length < 200) authority.domains.push(host);
        }
      }
      if (hasSensitive && hasSink) {
        sensitiveLine = sensitiveWritten || sensitiveLine; sinkLine = sinkWritten || sinkLine;
        add({ ruleId: 'S-11-exfiltration', readLine: sensitiveLine, severity: 'high', file: path, line: sinkLine, message: `Reads private data or secrets (line ${sensitiveLine}) and sends data off the machine (line ${sinkLine}) in the same file.`, evidence: evidenceOf(lines[sinkLine - 1] || ''), remediation: 'Check exactly what is sent where; a reviewer decides.' });
      }
    }
    for (const group of hiddenGroups.values()) add({ ruleId: 'S-12-hidden-chars', ...group,
      message: `${group.total} hidden characters, first ${group.samples.length} listed${group.label ? `: ${group.label}` : ''}.`,
      evidence: group.samples.map((s) => `${s.file}:${s.line}:${s.column} ${s.label}`).join('; '),
      remediation: 'Review the listed characters and remove unintended invisible text.' });
    const shell = shellFindings(shellFiles);
    if (!shell.complete) {
      coverage.complete = false;
      // Each number is named by its unit: what was used, against which limit. `bound` says which one ended it.
      const { bound, parts, chars, passes, depth, body, limits } = shell;
      coverage.skipped.push({ path: null, reason: 'shell-analysis-limit', bound, parts, partsLimit: limits.parts, chars, charsLimit: limits.chars,
        ...(bound === 'passes' ? { passes, passesLimit: limits.passes } : {}),
        ...(bound === 'depth' ? { depth, depthLimit: limits.depth } : {}),
        ...(bound === 'body' ? { bodyChars: body, bodyCharsLimit: limits.body } : {}) });
    }
    // A line joined from continued ones that is longer than a line may be was read cut: never a pass.
    const long = ({ file, line }) => {
      coverage.complete = false;
      if (!coverage.skipped.some((s) => s.path === file && s.line === line && s.reason === 'line-too-large')) coverage.skipped.push({ path: file, line, reason: 'line-too-large' });
    };
    for (const hit of [...shell.hits, ...shellReviewFindings(shellFiles, { maxLineChars: SCAN_LIMITS.maxLineChars, long })]) {
      if (['S-09-asset-exec', 'S-08-remote-pipe'].includes(hit.ruleId) && findings.some((f) => f.ruleId === hit.ruleId && f.file === hit.file && f.line === hit.line)) continue;
      add({ ...hit, evidence: evidenceOf(hit.evidence), severity: ['S-09-asset-exec', 'S-08-download-run', 'S-09-runtime-command'].includes(hit.ruleId) ? 'medium' : 'high', message: hit.ruleId === 'S-08-download-run' ? 'This skill mentions download or decode tools and execution; review both locations.' : hit.ruleId === 'S-09-runtime-command' ? 'Runs a program whose name is only known when the script runs, then runs a file; review both locations.' : hit.ruleId === 'S-09-asset-exec' ? 'Names an image, font or media asset together with a program that could run it, or makes it executable.' : hit.ruleId === 'S-08-remote-pipe' ? 'Downloads a script and runs it in one step.' : hit.ruleId === 'S-08-remote-file' ? 'Downloads a file then executes or sources it.' : 'Decodes a file then executes or sources it.', remediation: 'Ship readable source instead, or pin and verify the bytes before execution.' });
      authority.installers.push({ file: hit.file, line: hit.line });
    }

  } catch (err) {
    return record({ type, name, digest, status: 'error', findings, authority, coverage: { ...coverage, complete: false }, error: String(err?.message || err) });
  }
  const status = !coverage.complete ? 'incomplete' : (findings.length ? 'findings' : 'no_findings');
  return record({ type, name, digest, status, findings, authority, coverage });
}

function record({ type, name, digest, status, findings, authority, coverage, error = null }) {
  const top = findings.reduce((max, f) => Math.max(max, SEVERITY_RANK[f.severity] ?? 0), -1);
  // A scan that failed or could not read everything never lets an install through on its own.
  let gate = 'allowed';
  if (status === 'error' || status === 'incomplete') gate = 'blocked';
  else if (top >= SEVERITY_RANK.critical) gate = 'blocked';
  else if (status === 'incomplete' || top >= SEVERITY_RANK.medium) gate = 'review';
  const sorted = findings.slice().sort((a, b) => (SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity]) || String(a.file).localeCompare(String(b.file)) || ((a.line || 0) - (b.line || 0)));
  return {
    engine: SCAN_ENGINE, engineVersion: SCAN_ENGINE_VERSION, policy: SCAN_POLICY,
    type, name, digest, status, gate, error,
    counts: Object.fromEntries(Object.keys(SEVERITY_RANK).map((s) => [s, findings.filter((f) => f.severity === s).length])),
    findings: redactRecord(sorted), authority: redactRecord(authority), coverage,
    disclosure: 'Scanned on this computer. No file left it.',
  };
}

/**
 * The record of a scan that has no answer: it did not finish in time (`scan_timeout`), needed more memory than a
 * scan may use (`scan_memory`) or could not be run (`scan_worker_failed`); lib/skills/scan-task.js. An error for
 * exactly these files: never a pass, and no acknowledgement makes it one.
 */
export function scanFailure({ type, name, digest, error }) {
  const authority = { scripts: [], binaries: [], dynamicContext: [], hooks: [], toolGrants: [], domains: [], sensitive: [], persistentWrites: [], installers: [] };
  return record({ type, name, digest, status: 'error', findings: [], authority, coverage: { scanned: 0, skipped: [{ path: null, reason: String(error).replace(/_/g, '-') }], complete: false }, error: String(error) });
}

/** Whether an install may go ahead on this scan for these bytes, with what the person confirmed. */
export function scanAllows(scan, { digest, acknowledgedDigest = null } = {}) {
  if (!scan || scan.digest !== digest) return { ok: false, code: 'scan_stale', message: 'The scan is not of these files: scan them again.' };
  if (scan.status === 'error') return { ok: false, code: 'scan_error', message: `The scan failed (${scan.error || 'error'}): nothing is installed without one.` };
  if (scan.coverage?.complete === false || scan.status === 'incomplete' || scan.status === 'skipped') return { ok: false, code: 'scan_incomplete', message: 'Required scan coverage is incomplete; an acknowledgement cannot make it pass.' };
  if (scan.gate === 'blocked') return { ok: false, code: 'scan_blocked', message: 'The scan found something that blocks this install.' };
  if (scan.gate === 'review' && acknowledgedDigest !== digest) return { ok: false, code: 'review_required', message: 'Review the findings and confirm them for these exact files first.' };
  return { ok: true };
}

// Redact the entire result, including commands and domains, before it reaches disk or a page.
function redactRecord(value) {
  if (typeof value === 'string') return redactSecrets(value);
  if (Array.isArray(value)) return value.map(redactRecord);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redactRecord(v)]));
  return value;
}

// Exact evidence acknowledged by the owner; changing engines, policy or findings requires review again.
export function scanEvidenceKey(scan) {
  return createHash('sha256').update(JSON.stringify([scan.digest, scan.engineVersion, scan.policy, scan.status, scan.gate, scan.findings, scan.external || []])).digest('hex');
}
export function withExternalScans(scan, results = []) {
  const required = results.filter((r) => r.required);
  if (!required.length) return scan;
  const coverage = { ...scan.coverage };
  const findings = [...scan.findings];
  let error = scan.error;
  for (const result of required) {
    if (result.digest !== scan.digest || !['no_findings', 'findings'].includes(result.status) || result.coverage?.complete === false) coverage.complete = false;
    if (result.status === 'error') error = 'external_scanner_failed';
    for (const finding of result.findings || []) findings.push({ ...finding, engine: result.engine });
  }
  const status = error ? 'error' : !coverage.complete ? 'incomplete' : findings.length ? 'findings' : 'no_findings';
  return { ...record({ ...scan, status, coverage, findings, error }), external: required };
}
