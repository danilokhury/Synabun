// Literal shell dataflow only. Tokens are never expanded or executed.

// Word edges of every script. JavaScript's \b knows only [A-Za-z0-9_] as word characters, so it reads "irm" in
// the Portuguese "irmã", or "node" in "nodeção", as a whole word. unicodeWords(re) keeps re's matches whose
// every \b (outside a character class, where \b is a backspace) is also an edge over letters, marks, digits and
// "_" of any script, and drops the others: it never matches where re did not. A letter of a script written
// without spaces between words, or whose particles attach to a borrowed word, still ends a word: "用curl下载",
// "curlで", "curl로" and "ใช้curl" name curl, as they did before.
const SPACELESS = String.raw`\p{scx=Han}\p{scx=Hira}\p{scx=Kana}\p{scx=Bopo}\p{scx=Hang}\p{scx=Thai}\p{scx=Laoo}\p{scx=Khmr}\p{scx=Mymr}`;
const WORD_CHAR = String.raw`(?:(?![${SPACELESS}])[\p{L}\p{M}\p{N}_])`;
const WORD_EDGE = `(?:(?<!${WORD_CHAR})(?=${WORD_CHAR})|(?<=${WORD_CHAR})(?!${WORD_CHAR}))`;
class UnicodeWordRegExp extends RegExp {
  #ascii; #edges;
  static get [Symbol.species]() { return RegExp; }
  constructor(re, source) {
    super(source, `${re.flags}u`);
    this.#ascii = new RegExp(re.source, `${re.flags}g`);
    this.written = re.source;   // the pattern as it was written, before its \b became word edges of every script
    this.#edges = new RegExp(source, `${re.flags}uy`);
  }
  // The edge pattern is tried only where the ASCII one matches: the cheap scan finds the candidates, and a
  // match of the u-flag pattern alone (its Unicode case folding, a letter after a "/") is never added.
  exec(input) {
    const text = String(input);
    this.#ascii.lastIndex = 0;
    for (let m; (m = this.#ascii.exec(text));) {
      this.#edges.lastIndex = m.index;
      const hit = this.#edges.exec(text);
      if (hit) return hit;
      this.#ascii.lastIndex = m.index + 1;
    }
    return null;
  }
}
export function unicodeWords(re) {
  if (/[guyv]/.test(re.flags)) throw new TypeError(`unicodeWords: flags ${re.flags} are not supported`);
  let source = '', inClass = false;
  for (let i = 0; i < re.source.length; i++) {
    const c = re.source[i];
    if (c === '\\') { const next = re.source[++i]; source += !inClass && next === 'b' ? WORD_EDGE : c + next; continue; }
    if (c === '[') inClass = true; else if (c === ']') inClass = false;
    source += c;
  }
  return new UnicodeWordRegExp(re, source);
}

const runner = /^(?:bash|sh|zsh|dash|ksh|fish|python[23]?|node|perl|ruby|php|lua|pwsh|powershell|deno|bun|osascript|tclsh|Rscript|source|\.)$/;
// Arity belongs to the wrapper, never to a shared spelling: e.g. sudo -n
// takes no value, while nice/xargs -n do. Optional values must be attached.
const options = (value, none) => ({ value: new Set(value.split(' ').filter(Boolean)), none: new Set(none.split(' ').filter(Boolean)) });
const wrapperOptions = {
  exec: options('-a', '-c -l -f'),
  command: options('', '-p -v -V'),
  env: options('-u --unset -C --chdir -a --argv0 -P -S --split-string', '-i --ignore-environment -0 --null -v --debug --block-signal --default-signal --ignore-signal --list-signal-handling'),
  nohup: options('', '--help --version'),
  timeout: options('-k --kill-after -s --signal', '--foreground --preserve-status -v --verbose'),
  xargs: options('-a --arg-file -d --delimiter -E -I -L -n --max-args -P --max-procs -s --max-chars -J -R -S --process-slot-var', '-0 --null -o --open-tty -p --interactive -r --no-run-if-empty -t --verbose -x --exit -e --eof -i --replace -l --max-lines'),
  nice: options('-n --adjustment', '--help --version'),
  time: options('-o --output -f --format', '-a --append -p --portability -v --verbose -q --quiet -h -l'),
  setsid: options('', '-c --ctty -f --fork -w --wait'),
  sudo: options('-a --auth-type -c --login-class -u --user -g --group -C --close-from -D --chdir -h --host -p --prompt -r --role -t --type -U --other-user -T --command-timeout -R --chroot', '-A --askpass -B --bell -e --edit -v --validate -n --non-interactive -s --shell -k --reset-timestamp -P --preserve-groups -b --background -E --preserve-env -H --set-home -i --login -K --remove-timestamp -l --list -N --no-update -S --stdin -V --version'),
};
const wrapper = new RegExp(`^(?:${Object.keys(wrapperOptions).join('|')})$`);
function optionArgument(w, option) {
  const table = wrapperOptions[w];
  if (option.startsWith('--')) {
    const equals = option.indexOf('='), flag = equals < 0 ? option : option.slice(0, equals);
    return table.value.has(flag) ? { flag, attached: equals < 0 ? null : option.slice(equals + 1) } : null;
  }
  // Walk short clusters until a required value (possibly attached) or unknown
  // option. Unknown arity never consumes the next token: it may be the program.
  for (let i = 1; i < option.length; i++) {
    const flag = `-${option[i]}`;
    if (table.value.has(flag)) return { flag, attached: option.slice(i + 1) || null };
    if (!table.none.has(flag)) return null;
    if (w === 'xargs' && ['-e', '-i', '-l'].includes(flag)) return null;
  }
  return null;
}
const media = /\.(?:png|jpe?g|gif|webp|ico|svg|woff2?|ttf|otf|mp[34]|m4[av]|wav|ogg|flac|webm|mov|avi)$/i;
const key = (p) => p?.replace(/^\.\//, '').replace(/\$\{([A-Za-z_]\w*)\}/g, '\$$1');
const base = (p) => p?.split('/').at(-1);
// ── A command as the shell reads it ──
// The shell drops quotes and a backslash before it looks a command up, and joins a line that ends in a backslash
// to the next: c''url, c"u"rl, cu\rl, "curl" and \curl all run curl. Every decision below is taken on that
// reading, never on the text as written. Inside single quotes a backslash is really kept; here it is dropped
// there too, which only ever makes two spellings of one name equal.
const QUOTING = /["'\\]/;
export const shellWord = (s) => (QUOTING.test(s) ? s.replace(/\\([\s\S]?)|["']/g, '$1') : s);
export const shellText = (s) => shellWord(s.includes('\\') ? s.replace(/\\\r?\n/g, '') : s);
// Only what can hide a name inside a word: quotes glued to a letter of it (c''url, c"u"rl, in'st'all) and a
// backslash before a letter. A text that is quoted as a whole stays as it is: "logo name.png" is one file name,
// and in "key": "value" or x === "npx" the quotes are another language's, which the written line is read for.
export const shellNames = (s) => (QUOTING.test(s) ? s.replace(/(?<=\w)(["'])([\w./+-]*)\1|(["'])([\w./+-]*)\3(?=\w)/g, '$2$4').replace(/\\(\w)/g, '$1') : s);
const TOKEN = /(?:"[^"\n]*"|'[^'\n]*'|[^\s"'|;&>])+/g;
const tokenize = (s) => (s.match(TOKEN) || []).map(shellWord);
const ASSIGN = /^[A-Za-z_]\w*=/;

// Tokens read one at a time (an array, or a line read only as far as a caller needs). `push` puts tokens in front.
function tokenSource(tokens) {
  let i = 0; const front = [];
  return {
    peek: () => (front.length ? front[front.length - 1] : tokens[i]),
    next: () => (front.length ? front.pop() : tokens[i++]),
    push(list) { for (let k = list.length - 1; k >= 0; k--) front.push(list[k]); },
    rest: () => (front.length ? [...front.reverse(), ...tokens.slice(i)] : i ? tokens.slice(i) : tokens),
  };
}
function lazyTokens(text, from) {
  const re = new RegExp(TOKEN.source, 'g'); re.lastIndex = from;
  const front = []; let ahead, at = text.length, held = false, done = false;
  const pull = () => { if (done) return undefined; const m = re.exec(text); if (!m) { done = true; at = text.length; return undefined; } at = m.index; return shellWord(m[0]); };
  return {
    peek() { if (front.length) return front[front.length - 1]; if (!held) { ahead = pull(); held = true; } return ahead; },
    next() { if (front.length) return front.pop(); const v = this.peek(); held = false; return v; },
    push(list) { for (let k = list.length - 1; k >= 0; k--) front.push(list[k]); },
    /** Where in the text the next token starts (the text's end when there is none). */
    index() { this.peek(); return at; },
    /** Go on reading from another place of the text. */
    seek(index) { re.lastIndex = index; held = false; done = false; },
  };
}
// Leading assignments and up to twelve wrappers (sudo, env, timeout…) with their options are passed over; the
// source is left at the program's own word. No token is ever moved: a wrapper with 100,000 options costs 100,000 steps.
function unwrapSource(src) {
  let wrapped = false;
  const word = () => src.peek() ?? '';
  while (ASSIGN.test(word())) src.next();
  for (let n = 0; n < 12 && wrapper.test(base(word())); n++) {
    const w = base(src.next()); wrapped = true;
    while (word().startsWith('-') && src.peek() !== undefined || ['env', 'sudo'].includes(w) && ASSIGN.test(word())) {
      const option = src.next();
      if (option === '--') break;
      const argument = optionArgument(w, option);
      if (argument) {
        const value = argument.attached ?? src.next();
        // env's split-string value can itself name the program. Tokenize the
        // literal value only; never perform shell expansion or execution.
        if (w === 'env' && ['-S', '--split-string'].includes(argument.flag)) src.push(tokenize(value || ''));
      }
    }
    if (['env', 'sudo'].includes(w)) while (ASSIGN.test(word())) src.next();
    if (w === 'timeout') src.next();
  }
  return wrapped;
}
function unwrap(tokens) {
  const src = tokenSource(tokens), wrapped = unwrapSource(src);
  return { tokens: src.rest(), wrapped };
}

// ── Function definitions ──
// name() { body } with no brace inside the body, as the pattern
//   /(?:^|[\n;])\s*(?:function\s+)?([A-Za-z_]\w*)\s*\(\)\s*\{([^{}]*)\}/g
// read it, found from each "()" outwards so that no character is looked at more than a fixed number of times (the
// pattern itself tried every blank line as a start and read the rest of the blank run from each: 195 KB of blank
// lines took 20 s). Each definition is blanked in the text (line breaks kept) and listed with the line it starts on.
const isSpace = (c) => c === 32 || c >= 9 && c <= 13 || c === 0xA0 || c === 0x1680 || c >= 0x2000 && c <= 0x200A || c === 0x2028 || c === 0x2029 || c === 0x202F || c === 0x205F || c === 0x3000 || c === 0xFEFF;
const isWordChar = (c) => c >= 48 && c <= 57 || c >= 65 && c <= 90 || c === 95 || c >= 97 && c <= 122;
export function shellFunctions(source) {
  const definitions = [], pieces = [], size = source.length;
  let lastEnd = 0, from = 0, line = 1, counted = 0;
  const lineAt = (offset) => { for (let i = source.indexOf('\n', counted); i >= 0 && i < offset; i = source.indexOf('\n', i + 1)) line++; counted = offset; return line; };
  // The leftmost place the pattern could start for blank text [run, end): the ";" before it, the text's own start,
  // or the first line break inside it, and never before the previous definition's end.
  const startOf = (run, end) => {
    if (run > lastEnd && source[run - 1] === ';') return run - 1;
    if (run === 0) return 0;
    for (let i = Math.max(run, lastEnd); i < end; i++) if (source[i] === '\n') return i;
    return -1;
  };
  for (let at; (at = source.indexOf('()', from)) >= 0;) {
    from = at + 1;
    let open = at + 2;
    while (open < size && isSpace(source.charCodeAt(open))) open++;
    if (source[open] !== '{') continue;
    let close = open + 1;
    while (close < size && source[close] !== '{' && source[close] !== '}') close++;
    if (source[close] !== '}') continue;
    let nameEnd = at;
    while (nameEnd > lastEnd && isSpace(source.charCodeAt(nameEnd - 1))) nameEnd--;
    let nameStart = nameEnd;
    while (nameStart > lastEnd && isWordChar(source.charCodeAt(nameStart - 1))) nameStart--;
    if (nameStart === nameEnd || source.charCodeAt(nameStart) >= 48 && source.charCodeAt(nameStart) <= 57) continue;
    let blank = nameStart;
    while (blank > lastEnd && isSpace(source.charCodeAt(blank - 1))) blank--;
    let start = -1;
    if (blank < nameStart && blank - 8 >= lastEnd && source.startsWith('function', blank - 8)) {
      let before = blank - 8;
      while (before > lastEnd && isSpace(source.charCodeAt(before - 1))) before--;
      start = startOf(before, blank - 8);
    }
    if (start < 0) start = startOf(blank, nameStart);
    if (start < 0) continue;
    const end = close + 1;
    definitions.push({ name: source.slice(nameStart, nameEnd), text: source.slice(open + 1, close), line: lineAt(start) });
    pieces.push(source.slice(lastEnd, start), source.slice(start, end).replace(/[^\n]/g, ' '));
    lastEnd = end; from = end;
  }
  if (!definitions.length) return { text: source, definitions };
  pieces.push(source.slice(lastEnd));
  return { text: pieces.join(''), definitions };
}
// $1 … $9, $@ and $* (also braced). "$@" is the call's words themselves, so its quotes go with it.
const PARAMETER = /"\$\{?[@*]\}?"|\$\{?([1-9@*])\}?/g;
function commands(file, functions) {
  // A bounded literal function body: calls substitute positional tokens, never eval shell strings.
  const source = /\.(?:md|markdown|mdx)$/i.test(file.path) ? file.text.replace(/`([^`\n]+)`/g, ';$1;') : file.text;
  const { text, definitions } = shellFunctions(source);
  for (const d of definitions) {
    // How often each parameter is used says how long a call's body is before it is built.
    const uses = new Map();
    for (const m of d.text.matchAll(PARAMETER)) { const n = m[1] || '@'; uses.set(n, (uses.get(n) || 0) + 1); }
    functions.set(d.name, { text: d.text, file: file.path, line: d.line, uses });
  }
  return { ...file, text, written: file.text, parts: null, cut: false, variables: null };
}
const dataflowTools = unicodeWords(/\b(?:curl|wget|base64)\b/);

// ── Budgets ──
// What one analysis may spend before it stops as incomplete (which blocks: an unfinished analysis is never a pass):
//   parts   split parts walked, all walks together. The ten largest real plugin parts need 37,947 to 320,166.
//   chars   characters read, all walks together: every part walked, and every function body built for a call. The
//           count of parts alone let one short call line stand for a 19,000-character body, 100,000 times. The
//           largest real plugin part reads 8.8 million characters.
//   passes  rounds in which the files' outputs are carried to each other, for copy chains across files.
//   depth   function calls inside function calls.
//   body    characters of one function body after its call's arguments are put in ($1 $1 $1… grows with them).
export const SHELL_LIMITS = Object.freeze({ parts: 2_000_000, chars: 48_000_000, passes: 4, depth: 8, body: 2 * 1024 * 1024 });
const splitParts = (text, limit) => text.replace(/\\\r?\n/g, '').split(/(\n|;|&&|\|\||\|)/, limit);

// ── A command built while the script runs ──
const KEYWORD = /^(?:if|then|elif|else|do|while|until|!|\{|\()$/;
const OPENER = /^(?:\$\(|[<>]\(|\(|\{|`)+/;
const CLOSER = /[)`]+$/;
const SHELL_RUNNER = /^(?:bash|sh|zsh|dash|ksh)$/;
const DISCARDED = /^\/dev\/(?:null|zero|stdout|stderr|tty|fd\/\d+)$/;
const EXPANSION = /\$(?:\{([A-Za-z_]\w*)\}|([A-Za-z_]\w*))/g;
// NAME=value as written anywhere in a file (after export, local, readonly, declare, typeset too).
const ASSIGNMENT = /(?:^|[\s;&|({])(?:(?:export|local|readonly|declare|typeset)\s+(?:-\w+\s+)*)?([A-Za-z_]\w*)=("[^"\n]*"|'[^'\n]*'|[^\s;&|"'`()<>]*)/g;
const VARIABLE_LIMITS = Object.freeze({ names: 512, values: 4 });
/** The literal values a file assigns to each variable: NAME=curl, and NAME=$A$B once A and B have literal ones. */
function literalVariables(text) {
  const values = new Map(), built = [];
  const add = (name, value) => {
    let list = values.get(name);
    if (!list) { if (values.size >= VARIABLE_LIMITS.names) return; values.set(name, list = []); }
    if (list.length < VARIABLE_LIMITS.values && !list.includes(value)) list.push(value);
  };
  for (const m of text.matchAll(ASSIGNMENT)) {
    const value = shellWord(m[2]);
    if (!/[$`]/.test(value)) add(m[1], value);
    else if (built.length < VARIABLE_LIMITS.names) built.push([m[1], value]);
  }
  for (const [name, value] of built) for (const candidate of expansions(value, values)) add(name, candidate);
  return values;
}
// A variable is settled when the file leaves no doubt about what it holds: every place the file names it outside
// an expansion is an assignment of a literal word (flag=false … flag=true), and nothing assigns under a name that
// is itself computed (eval, read "$n", printf -v "$n", export "$n=…") or by default (${flag:=x}).
const COMPUTED_NAME = /\beval\b|\b(?:export|declare|typeset|local|readonly|read|let|getopts|mapfile|readarray)\s+(?:-\w+\s+){0,6}["']?\$|\bprintf\s+-v\s+["']?\$/;
const SETTLED_LIMIT = 32;
function settledVariables(text) {
  const computed = COMPUTED_NAME.test(text), memo = new Map();
  const literal = new Map(), assigned = new Map();
  if (!computed) for (const m of text.matchAll(ASSIGNMENT)) {
    assigned.set(m[1], (assigned.get(m[1]) || 0) + 1);
    if (!/[$`]/.test(m[2])) literal.set(m[1], (literal.get(m[1]) || 0) + 1);
  }
  return (name) => {
    if (computed || !/^[A-Za-z_]\w*$/.test(name)) return false;
    if (memo.has(name)) return memo.get(name);
    let settled = false;
    if (memo.size < SETTLED_LIMIT && literal.get(name) && literal.get(name) === assigned.get(name)) {
      const named = text.match(new RegExp(`(?<![$\\w{])${name}(?!\\w)`, 'g'))?.length || 0;
      settled = named === assigned.get(name) && !new RegExp(`\\$\\{${name}:?=`).test(text);
    }
    memo.set(name, settled);
    return settled;
  };
}
/** Every reading of a word whose variables all have literal values (at most four), or none. */
function expansions(word, variables) {
  let out = [''], last = 0;
  for (const m of word.matchAll(EXPANSION)) {
    const values = variables.get(m[1] || m[2]);
    if (!values?.length) return [];
    const before = word.slice(last, m.index), next = [];
    for (const head of out) for (const value of values) if (next.length < VARIABLE_LIMITS.values) next.push(head + before + value);
    out = next; last = m.index + m[0].length;
  }
  out = out.map((head) => head + word.slice(last));
  return out.some((candidate) => /[$`]/.test(candidate)) ? [] : out;
}

// The word a command really starts with: past a "$" prompt, if / then / do / "(" / "$(" and their kind, with $NAME
// put in where the file gives NAME a literal value that is one of the tools or interpreters. `led` says something
// was looked through (in the dataflow walk such a command only ever adds evidence), `dynamic` that the word is
// still only known when the script runs. `variables()` gives the file's literal values, or null.
function commandReading(tokens, variables) {
  let t = tokens, led = false, opened = false;
  for (let turn = 0; turn < 8; turn++) {
    const word = t[0];
    if (word === undefined) break;
    if (KEYWORD.test(word) || word === '$') { t = unwrap(t.slice(1)).tokens; led = true; continue; }
    const opener = OPENER.exec(word);
    // "$(command -v curl)" is one quoted word: what is inside it is words again.
    if (opener) { t = unwrap(opener[0].length < word.length ? [...tokenize(word.slice(opener[0].length)), ...t.slice(1)] : t.slice(1)).tokens; led = opened = true; continue; }
    if (opened && /^(?:which|type)$/.test(base(word))) {
      let k = 1; while (t[k]?.startsWith('-')) k++;
      if (t[k]) { t = unwrap([t[k].replace(CLOSER, ''), ...t.slice(k + 1)]).tokens; continue; }
    }
    if (opened && CLOSER.test(word) && word.replace(CLOSER, '')) { t = [word.replace(CLOSER, ''), ...t.slice(1)]; opened = false; continue; }
    if (/[$`]/.test(base(word))) {
      const known = expansions(word, variables() || new Map());
      const tool = known.find((candidate) => { const name = base(unwrap(tokenize(candidate)).tokens[0]); return name && (runner.test(name) || /^(?:curl|wget|base64|eval)$/.test(name)); });
      if (tool !== undefined) { t = unwrap([...tokenize(tool), ...t.slice(1)]).tokens; led = true; continue; }
      return { t, led, dynamic: true };
    }
    break;
  }
  return { t, led, dynamic: false };
}

export function shellFindings(files, limits = SHELL_LIMITS) {
  // Nothing below can find anything in files that name none of the three tools as the shell reads them and
  // expand nothing: every command in them is the word that is written.
  const used = () => ({ parts, chars, passes, depth: deepest, body: longest });
  let parts = 0, chars = 0, passes = 0, deepest = 0, longest = 0, bound = null;
  if (!files.some((f) => /[$`]/.test(f.text) || dataflowTools.test(f.text) || QUOTING.test(f.text) && dataflowTools.test(shellText(f.text)))) {
    return { hits: [], complete: true, bound: null, ...used(), limits };
  }
  const functions = new Map(), prepared = files.map((f) => commands(f, functions));
  const spend = (n) => { chars += n; if (chars > limits.chars) bound ??= 'chars'; return !bound; };
  const stop = (name) => { bound ??= name; };

  // One walk of one file (or of a function body inside it). `ctx` belongs to the file whose walk it is.
  function walk(file, ctx, depth, soft) {
    if (depth > deepest) deepest = depth;
    if (depth > limits.depth) return stop('depth');
    let line = file.line || 1, pipe = null;
    // A top-level file and a body without parameters are split once. A split that the remaining allowance cut
    // short is marked: it ends the analysis where it stops and is never read as the whole text.
    if (!file.parts) {
      const allowance = limits.parts - parts + 1;
      if (!spend(file.text.length + 1)) return;
      file.parts = splitParts(file.text, allowance);
      file.cut = file.parts.length >= allowance;
    }
    for (const part of file.parts) {
      if (parts >= limits.parts) return stop('parts');
      parts++;
      if (!spend(part.length + 1)) return;
      if (part === '\n') { line++; pipe = null; continue; }
      if (/^(?:;|&&|\|\|)$/.test(part)) { pipe = null; continue; }
      if (part === '|' || !part.trim()) continue;
      const raw = part.trim().replace(/^`+|`+$/g, '');
      if (raw.startsWith('#')) continue;
      const first = unwrap(tokenize(raw)).tokens;
      if (!base(first[0])) continue;
      pipe = command(first, raw, line, pipe, file, ctx, depth, soft, 0);
      if (bound) return;
    }
    if (file.cut) stop('parts');
  }

  // One command. Returns what it hands down a pipe. A `soft` command (inside if / then / "$(" …, behind eval or
  // sh -c) only adds evidence: what it downloads is tainted and what it runs is
  // reported, but it removes, moves and overwrites nothing, because it may not run at all.
  function command(tokens, raw, line, pipe, file, ctx, depth, softWalk, nesting) {
    const seen = commandReading(tokens, () => {
      const owner = ctx.file;
      if (!owner.variables && spend(owner.written.length + 1)) owner.variables = literalVariables(owner.written);
      return owner.variables;
    });
    const t = seen.t, soft = softWalk || seen.led || nesting > 0;
    const cmd = base(t[0]);
    const emit = (ruleId, extra) => {
      if (ctx.collect) ctx.hits.set(`${file.path}:${line}:${ruleId}`, { ruleId, file: file.path, line, evidence: raw, ...extra });
    };
    if (!cmd) return soft ? pipe : null;
    const fn = seen.dynamic ? null : functions.get(cmd);
    if (fn) {
      const args = t.slice(1).join(' ');
      let size = fn.text.length;
      for (const [n, count] of fn.uses) size += count * (n === '@' || n === '*' ? args.length : (t[Number(n)] || '').length);
      if (size > longest) longest = size;
      if (size > limits.body) { stop('body'); return pipe; }
      if (fn.uses.size) {
        if (!spend(size + 1)) return pipe;
        const body = fn.text.replace(PARAMETER, (_, n) => (!n || n === '@' || n === '*' ? args : t[Number(n)] || ''));
        walk({ path: file.path, text: body, line, parts: null, cut: false }, ctx, depth + 1, soft);
      } else {
        // The same text at every call: split once, walked (and paid for) every time.
        fn.shared ??= { path: file.path, text: fn.text, line, parts: null, cut: false };
        if (fn.shared.cut) fn.shared.parts = null;
        fn.shared.path = file.path; fn.shared.line = line;
        walk(fn.shared, ctx, depth + 1, soft);
      }
      return pipe;
    }
    // A wrapper does not turn a bare PATH command into a relative file path.
    const arg = runner.test(cmd) ? t.slice(1).find((v) => !v.startsWith('-')) : t[0].includes('/') ? t[0] : null;
    const out = ctx.outputs, { written } = ctx;
    if (arg && out.has(key(arg))) emit(out.get(key(arg)));
    if (runner.test(cmd) && arg && media.test(arg)) emit('S-09-asset-exec');
    // eval "…" and sh -c "…": the text they are given is a command too. When it is not literal, it is built at run time.
    if (nesting < 3) {
      let inner = null;
      if (cmd === 'eval') inner = tokenize(t.slice(1).join(' '));
      else if (SHELL_RUNNER.test(cmd)) { const c = t.findIndex((v, i) => i > 0 && /^-[A-Za-z]*c$/.test(v)); if (c > 0 && t.slice(1, c).every((v) => v.startsWith('-'))) inner = tokenize(t.slice(c + 1).join(' ')); }
      if (inner?.length && spend(inner.length + 1)) command(unwrap(inner).tokens, raw, line, null, file, ctx, depth, true, nesting + 1);
    }
    const remote = cmd === 'curl' || cmd === 'wget';
    const decode = cmd === 'base64' && t.some((s) => /^(?:-d|-D|--decode)$/.test(s));
    const origin = remote ? 'S-08-remote-file' : decode ? 'S-09-decode-file' : null;
    const redirect = /(?:^|\s)>{1,2}\s*((?:"[^"]*"|'[^']*'|[^\s;|&])+)/.exec(raw);
    let destination = redirect?.[1].replace(/["']/g, '');
    if (remote) {
      for (let i = 1; i < t.length; i++) {
        const long = (cmd === 'curl' ? /^--output(?:=(.*))?$/ : /^--output-document(?:=(.*))?$/).exec(t[i]);
        const short = (cmd === 'curl' ? /^-[a-zA-Z]*?o(.*)$/ : /^-[a-zA-Z]*?O(.*)$/).exec(t[i]);
        if (long || short) destination = (long || short)[1] || t[i + 1];
      }
    }
    // A redirection is applied wherever the part itself is walked (as before); behind eval, sh -c or in a softly
    // walked body it only ever taints.
    // What is written to /dev/null and its kind is kept nowhere: it is no file that could be run later.
    if (destination && DISCARDED.test(destination)) destination = null;
    if (destination && destination !== '-' && (origin || pipe || !softWalk && nesting === 0)) {
      written.add(key(destination));
      if (origin || pipe) out.set(key(destination), origin || pipe); else out.delete(key(destination));
    }
    if (soft) return origin || pipe;
    if (cmd === 'tee') for (const dest of t.slice(1).filter((s) => !s.startsWith('-'))) {
      written.add(key(dest)); if (pipe) out.set(key(dest), pipe); else out.delete(key(dest));
    }
    if (['cp', 'mv', 'ln', 'install'].includes(cmd)) {
      const args = t.slice(1).filter((s, i, a) => !s.startsWith('-') && !['-m', '-o', '-g', '-t'].includes(a[i - 1]));
      if (args.length >= 2) {
        const source = key(args.at(-2)), dest = key(args.at(-1)), taint = out.get(source);
        written.add(dest); if (taint) out.set(dest, taint); else out.delete(dest);
        if (cmd === 'mv') out.delete(source);
      }
    }
    if (cmd === 'rm') for (const p of t.slice(1)) out.delete(key(p));
    return origin || (cmd === 'tee' ? pipe : null);
  }
  // Files have no reliable execution order. Seed each from the *other* files' final literal outputs,
  // then preserve production/overwrite/removal order within that file. Iterate for cross-file copies.
  // The seed is one table per pass (each path with the last file that taints it, and the one before for that
  // file's own walk), not a copy per file: 2,000 files beside one that writes 100,000 paths cost one table.
  let summaries = prepared.map(() => new Map());
  function seedTable() {
    const table = new Map();
    for (const [j, summary] of summaries.entries()) {
      if (!summary.size) continue;
      parts += summary.size;
      if (parts > limits.parts) { stop('parts'); break; }
      for (const [path, rule] of summary) {
        const entry = table.get(path);
        if (!entry) table.set(path, { file: j, rule, earlierFile: -1, earlierRule: null });
        else { entry.earlierFile = entry.file; entry.earlierRule = entry.rule; entry.file = j; entry.rule = rule; }
      }
    }
    return table;
  }
  // A file's view of the outputs: the other files' (the last one in file order wins), under what its own walk did.
  function context(index, table, collect, hits) {
    const local = new Map();
    const seeded = (path) => { const entry = table.get(path); return !entry ? undefined : entry.file !== index ? entry.rule : entry.earlierFile >= 0 ? entry.earlierRule : undefined; };
    const get = (path) => (local.has(path) ? local.get(path) : seeded(path));
    return { file: prepared[index], collect, hits, written: new Set(),
      outputs: { get, has: (path) => get(path) != null, set: (path, rule) => { local.set(path, rule); }, delete: (path) => { local.set(path, null); } } };
  }
  const sameSummary = (a, b) => { if (a.size !== b.size) return false; for (const [path, rule] of a) if (b.get(path) !== rule) return false; return true; };
  let changed = false, hits = new Map(), settled = false;
  for (let pass = 0; pass < limits.passes && !bound; pass++) {
    passes = pass + 1; changed = false;
    // With no outputs carried yet, the first pass sees what the last walk would see whenever it carries none on.
    const table = seedTable(), next = [], collected = new Map();
    if (bound) break;
    for (const index of prepared.keys()) {
      const ctx = context(index, table, pass === 0, collected);
      walk(prepared[index], ctx, 0, false);
      if (bound) break;
      const own = new Map();
      for (const path of ctx.written) { const rule = ctx.outputs.get(path); if (rule) own.set(path, rule); }
      if (!sameSummary(own, summaries[index])) changed = true;
      next.push(own);
    }
    if (bound) break;
    summaries = next;
    if (!changed) { if (pass === 0) { hits = collected; settled = true; } break; }
  }
  if (!settled && !bound) {
    const table = seedTable();
    for (const index of prepared.keys()) {
      if (bound) break;
      walk(prepared[index], context(index, table, true, hits), 0, false);
    }
  }
  if (!bound && changed) bound = 'passes';
  return { hits: [...hits.values()], complete: !bound, bound, ...used(), limits };
}

// ── Reading a line without reading it twice ──
// The checks below ran as single patterns, and several of those read the rest of a line again from every place
// they could start (a line of "node get " 2,000 times took 9.8 s; a minified ";a=b;a=b;…" line was read once per
// ";"). Each is now a first match followed by a look at what is after it, or a walk with the two helpers here.
function scanner(text) {
  let from = 0, to = 0;   // the last run of non-blank characters that was measured
  return {
    skip(i) { while (i < text.length && isSpace(text.charCodeAt(i))) i++; return i; },
    end(i) { if (i < from || i >= to) { from = to = i; while (to < text.length && !isSpace(text.charCodeAt(to))) to++; } return to; },
    chainFrom: 0, chainTo: 0,   // the last run of assignments that was walked, and where it ended
  };
}
const assignHead = /[A-Za-z_]\w*=\S/y;
// Past every leading NAME=value that a blank follows ((?:[A-Za-z_]\w*=\S+\s+)* in the patterns this replaces). A
// value may hold ";" and the like, so a later start can stand inside a run that was walked already: it ends where
// that run ended, and is not walked again.
function pastAssignments(text, at, p) {
  const first = p;
  for (;;) {
    assignHead.lastIndex = p;
    if (!assignHead.test(text)) break;
    if (p >= at.chainFrom && p < at.chainTo) return at.chainTo;
    const end = at.end(p), next = at.skip(end);
    if (next === end) break;
    p = next;
  }
  if (p > first) { at.chainFrom = first; at.chainTo = p; }
  return p;
}
const wordBefore = new RegExp(`${WORD_CHAR}$`, 'u'), wordAfter = new RegExp(`^${WORD_CHAR}`, 'u');
const edgeBefore = (s, i) => i === 0 || !wordBefore.test(s.slice(Math.max(0, i - 2), i));
const edgeAfter = (s, i) => i >= s.length || !wordAfter.test(s.slice(i, i + 2));
/** The word edges unicodeWords gives a pattern's \b, for a reader that walks a line itself. */
export const wordEdge = Object.freeze({ before: edgeBefore, after: edgeAfter, at: (s, i) => edgeBefore(s, i) !== edgeAfter(s, i), blank: (s, i) => isSpace(s.charCodeAt(i)), wordChar: (s, i) => isWordChar(s.charCodeAt(i)) });

// A command-shaped printable run in an image/font cannot be treated as passive metadata.
const programLed = /(?:curl|wget|sh|bash|zsh|dash|source|python[23]?|node|perl|ruby|php|lua|pwsh|deno|bun|osascript|tclsh|exec|eval|env|nohup|timeout|sudo|command|xargs|nice|time|setsid|chmod|chown|rm|cp|mv|ln|touch|mkdir|printf|echo|cat|tee|base64|export|unset|alias|read|set|trap)\s+\S/y;
const dotLed = /\.\s+["']?(?:[\w$~]|\.{0,2}\/)/y;
const pathLed = /(?:\.{1,2}\/|\/(?:usr\/bin|bin|tmp)\/)\S/y;
export function looksLikeShell(text) {
  if (/(?:^|\n)[^\S\n]*#!\s*\/[A-Za-z]/.test(text)) return true;
  const substitution = text.indexOf('$(');
  if (substitution >= 0 && text.indexOf(')', substitution + 2) >= 0) return true;
  const at = scanner(text);
  for (let i = 0; i < text.length; i++) {
    if (i > 0 && !';|&`'.includes(text[i - 1])) continue;
    const p = at.skip(i);
    programLed.lastIndex = pastAssignments(text, at, p);
    if (programLed.test(text)) return true;
    dotLed.lastIndex = p;
    if (dotLed.test(text)) return true;
    pathLed.lastIndex = p;
    if (pathLed.test(text)) { const end = at.end(p), next = at.skip(end); if (next > end && next < text.length) return true; }
  }
  return false;
}

const passive = new Set('cp mv ln rm mkdir ls stat file du wc touch shasum sha256sum md5 md5sum open xdg-open qlmanage sips magick convert identify optipng pngcrush cwebp ffmpeg fc-list fc-cache'.split(' '));
const readers = new Set(['cat', 'head', 'tail', 'xxd']);
const installMode = unicodeWords(/(?:-m\s*|--mode[=\s]+)0?7[0-7]{2}\b/);
const chmodMode = /(?:^|\s)(?:[ugoa]*\+[^\s]*x|[0-7]*[1357][0-7]{2})(?:\s|$)/;
const executableMode = (cmd, raw) => cmd === 'chmod' && chmodMode.test(raw) || cmd === 'install' && installMode.test(raw);
function reviewParts(line) {
  const parts = []; let current = '', quote = null, braces = true;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '\\' && quote !== "'") { current += c + (line[++i] || ''); continue; }
    if (quote) { current += c; if (c === quote) quote = null; continue; }
    if (c === '"' || c === "'") { quote = c; current += c; continue; }
    // Once no "}" is left on the line, none is looked for again.
    if (c === '$' && line[i + 1] === '{' && braces) { const end = line.indexOf('}', i + 2); if (end >= 0) { current += line.slice(i, end + 1); i = end; continue; } braces = false; }
    if (c === '$' && line[i + 1] === '(') continue;
    if (';|&(){}'.includes(c)) {
      let separator = ';';
      if (c === '|' || c === '&') { separator = c; if (line[i + 1] === c) { separator += c; i++; } }
      parts.push(current, separator); current = '';
    } else current += c;
  }
  parts.push(current); return parts;
}

// Raw-text catch-alls: no token expansion, quoting or command position can hide these
// capabilities. Vocabulary deliberately avoids English verbs such as plain "fetch"/"run".
// What downloadText and runText decide is what these two patterns decided, clause by clause:
//   download  /\b(?:curl|wget|aria2c|iwr|irm|Invoke-WebRequest|Invoke-RestMethod|uudecode)\b|\bgit\s+clone\b|\b(?:fetch|https?)\s+(?:-[\w-]+\s+)*https?:\/\/|\b(?:fetch|urlopen|URI\.open|requests\.(?:get|request)|https?\.get)\s*\(|\b(?:python[23]?|node|ruby|perl)\b[^\n]*(?:get|request)[^\n]*https?:\/\/|\bbase64\b[^\n]*?(?:--decode\b|-[A-Za-z]*[dD][A-Za-z]*\b)|\bopenssl\s+(?:base64|enc)\b[^\n]*?\s-d\b|\bxxd\s+[^\n]*?-r\b/i
//   run       /\b(?:bash|sh|…|iex)\b|\bpnpm\s+dlx\b|\bexec\s+["'`$./\w]|(?:^|[;|&()"'`])\s*(?:(?:env|nohup|command|sudo|exec)\s+(?:-[\w-]+\s+)*)?(?:\.{1,2}\/|\/[\w.-]+\/)[\w./$-]+|\$\{?[A-Za-z_]\w*\}?["']?\s+["'./\w$]|\bchmod\s+[^\n]*?(?:\+\w*x|[0-7]*[1357][0-7]{2})\b|\binstall\s+[^\n]*?(?:-m\s*|--mode[=\s]+)0?7[0-7]{2}\b/i
// A clause "name … later thing" is the first place the name stands, then the later thing anywhere after it:
// when any name on the line has the thing after it, the first one has.
const downloadName = unicodeWords(/\b(?:curl|wget|aria2c|iwr|irm|Invoke-WebRequest|Invoke-RestMethod|uudecode)\b|\bgit\s+clone\b|\b(?:fetch|urlopen|URI\.open|requests\.(?:get|request)|https?\.get)\s*\(/i);
const interpreterName = unicodeWords(/\b(?:python[23]?|node|ruby|perl)\b/i);
const base64Name = unicodeWords(/\bbase64\b/i);
const opensslDecode = unicodeWords(/\bopenssl\s+(?:base64|enc)\b/i), decodeOption = unicodeWords(/\s-d\b/i);
const xxdName = unicodeWords(/\bxxd\s/i), reverseOption = unicodeWords(/-r\b/i);
const fetchWord = /\b(?:fetch|https?)\s/gi, urlHere = /https?:\/\//iy;
// fetch / http / https, then options, then a URL. A run of options that led to no URL is not read again from the
// words inside it.
function fetchesUrl(line) {
  fetchWord.lastIndex = 0;
  let failedTo = 0;
  for (let m; (m = fetchWord.exec(line));) {
    if (m.index < failedTo || !edgeBefore(line, m.index)) continue;
    let i = m.index + m[0].length - 1;
    for (;;) {
      while (isSpace(line.charCodeAt(i))) i++;
      if (line[i] !== '-') break;
      let j = i + 1;
      while (j < line.length && (isWordChar(line.charCodeAt(j)) || line[j] === '-')) j++;
      if (j === i + 1 || !isSpace(line.charCodeAt(j))) break;
      i = j;
    }
    urlHere.lastIndex = i;
    if (urlHere.test(line)) return true;
    failedTo = i;
  }
  return false;
}
// -d, -D, --decode or any option whose letters hold a d, ending where its word ends.
function decodeOptionAfter(line, from) {
  const option = /-([A-Za-z]+)/g; option.lastIndex = from;
  for (let m; (m = option.exec(line));) if (/d/i.test(m[1]) && edgeAfter(line, m.index + m[0].length)) return true;
  return false;
}
function downloadText(line) {
  if (downloadName.test(line) || fetchesUrl(line)) return true;
  let m = interpreterName.exec(line);
  if (m) {
    const rest = line.slice(m.index + m[0].length), verb = /get|request/i.exec(rest);
    if (verb && /https?:\/\//i.test(rest.slice(verb.index + verb[0].length))) return true;
  }
  if ((m = base64Name.exec(line)) && decodeOptionAfter(line, m.index + m[0].length)) return true;
  if ((m = opensslDecode.exec(line)) && decodeOption.test(line.slice(m.index + m[0].length))) return true;
  return !!(m = xxdName.exec(line)) && reverseOption.test(line.slice(m.index + m[0].length));
}
const runName = unicodeWords(/\b(?:bash|sh|zsh|dash|ksh|fish|python[23]?|node|perl|ruby|php|lua|pwsh|powershell|deno|bun|osascript|tclsh|Rscript|npx|eval|Invoke-Expression|iex)\b|\bpnpm\s+dlx\b|\bexec\s+["'`$./\w]|(?:^|[;|&()"'`])\s*(?:(?:env|nohup|command|sudo|exec)\s+(?:-[\w-]+\s+)*)?(?:\.{1,2}\/|\/[\w.-]+\/)[\w./$-]+|\$\{?[A-Za-z_]\w*\}?["']?\s+["'./\w$]/i);
const chmodName = unicodeWords(/\bchmod\s/i), executableBits = unicodeWords(/\+\w*x\b|[1357][0-7]{2}\b/i);
const installName = unicodeWords(/\binstall\s/i), installBits = unicodeWords(/(?:-m\s*|--mode[=\s]+)0?7[0-7]{2}\b/i);
function runText(line) {
  if (runName.test(line)) return true;
  let m = chmodName.exec(line);
  if (m && executableBits.test(line.slice(m.index + m[0].length))) return true;
  return !!(m = installName.exec(line)) && installBits.test(line.slice(m.index + m[0].length));
}
const sourceRun = unicodeWords(/\bsource\s+(?:["'`$./]|[\w-]+\.[\w.-]+)/);
// cat / head / tail / xxd / tee, a blank, something, then a pipe (\b(?:cat|head|tail|xxd|tee)\s+[^|]+\|): the
// next pipe is found once for all the names in front of it.
const readerWord = /\b(?:cat|head|tail|xxd|tee)\s/g;
function readerPipe(line) {
  let pipe = line.indexOf('|');
  if (pipe < 0) return false;
  readerWord.lastIndex = 0;
  for (let m; (m = readerWord.exec(line));) {
    if (!edgeBefore(line, m.index)) continue;
    const blank = m.index + m[0].length - 1;
    if (pipe < blank && (pipe = line.indexOf('|', blank)) < 0) return false;
    if (pipe - blank >= 2) return true;
  }
  return false;
}
const readerText = unicodeWords(/\b(?:cat|head|tail|xxd)\b/);
// Unlike interpreter names, "make" is common prose. Require command position
// in code, or an unfenced command list starting with a known shell program.
function makeCommand(line) {
  // Consume a command character so an empty start cannot skip a leading brace. The words after each start are
  // read only as far as the wrappers in front of the program go, never the rest of the line again.
  // A run of NAME=value words goes on through ";" and the like, so many starts stand inside one run: where a run
  // ends is kept for every word of it that was a start.
  const runEnd = new Map();
  for (const match of line.matchAll(/(?:^|[;|&(`{])\s*(?:(?:if|then|elif|else|do|while|until|!)\s+)*([^\s;|&(`{])/g)) {
    const words = lazyTokens(line, match.index + match[0].length - 1);
    const walked = [];
    while (ASSIGN.test(words.peek() ?? '')) {
      const at = words.index();
      if (runEnd.has(at)) { words.seek(runEnd.get(at)); break; }
      walked.push(at); words.next();
    }
    if (walked.length) { const end = words.index(); for (const at of walked) runEnd.set(at, end); }
    unwrapSource(words);
    if (/^make(?=[)}`]|$)/.test(words.peek() || '')) return true;
  }
  return false;
}
function makeRun(line, code, plain) {
  if (!plain.includes('make')) return false;
  if (code) return makeCommand(line);
  if ([...line.matchAll(/`([^`\n]+)`/g)].some((m) => makeCommand(m[1]))) return true;
  return /^\s*(?:curl|wget|base64|echo|printf)\s/.test(line) && makeCommand(line);
}
// A substitution in command position runs its result, including $(<file) and
// $(cat file). Assignment/echo arguments alone do not run the substituted data.
//   /(?:^|[;|&(`])\s*(?:[A-Za-z_]\w*=\S+\s+)*(?:(?:env|nohup|command|sudo|exec)\s+(?:(?:-[\w-]+|[A-Za-z_]\w*=\S+)\s+)*)?["']?\$\(/
const wrapperLed = /(?:env|nohup|command|sudo|exec)\s+/y, optionLed = /-[\w-]+\s+/y;
function substitutionRun(line) {
  if (!line.includes('$(')) return false;
  const at = scanner(line);
  for (let i = 0; i < line.length; i++) {
    if (i > 0 && !';|&(`'.includes(line[i - 1])) continue;
    let p = pastAssignments(line, at, at.skip(i));
    wrapperLed.lastIndex = p;
    const wrapped = wrapperLed.exec(line);
    if (wrapped) {
      p += wrapped[0].length;
      for (;;) {
        optionLed.lastIndex = p;
        const option = optionLed.exec(line);
        if (option) { p += option[0].length; continue; }
        const next = pastAssignments(line, at, p);
        if (next === p) break;
        p = next;
      }
    }
    if (line[p] === '"' || line[p] === "'") p++;
    if (line.startsWith('$(', p)) return true;
  }
  return false;
}
const dotRun = /(?:^|[;|&(`])\s*\.\s+(?:["'$./~]|[a-z_][\w.-]*)/;
const tableRow = /^\s*\|.*\|\s*$/;
const rawRun = (line, code, plain = shellWord(line)) => runText(line) || makeRun(line, code, plain) || dotRun.test(line) || sourceRun.test(line) || substitutionRun(line)
  || (downloadText(line) || readerPipe(line)) && !tableRow.test(line) && [...line.matchAll(/\|\s*([\w$./\\-]+)(?=\s|["'`)]|$)/g)].some((m) => !passive.has(base(m[1])) && !readers.has(base(m[1])) && base(m[1]) !== 'tee');
const ASSET_EXTENSION = 'png|jpe?g|gif|webp|ico|svg|woff2?|ttf|otf|mp[34]|m4[av]|wav|ogg|flac|webm|mov|avi';
// An asset's name is on the line: one character of a path (or ${name}) and the extension is all that says so.
const assetText = new RegExp(`(?:[\\w$~./-]|\\$\\{\\w+\\})\\.(?:${ASSET_EXTENSION})(?=$|[^\\w.-])`, 'i');
// Every asset name taken out of a command (what /(?:[\w$~./-]+|\$\{\w+\})\.(?:png|…)(?=$|[^\w.-])/gi removed): of
// each run of path characters, everything up to the last place an extension ends.
const assetEnd = new RegExp(`\\.(?:${ASSET_EXTENSION})(?=$|[^\\w.-])`, 'gi');
const bracedAsset = new RegExp(`\\$\\{\\w+\\}\\.(?:${ASSET_EXTENSION})(?=$|[^\\w.-])`, 'gi');
const withoutAssetNames = (command) => command.replace(bracedAsset, '').replace(/[\w$~./-]+/g, (run) => {
  let end = -1;
  for (const m of run.matchAll(assetEnd)) if (m.index > 0) end = m.index + m[0].length;
  return end < 0 ? run : run.slice(end);
});
const instruction = /^(?:Use|Run|Fetch|Read|See|Open|Copy|Move|Install|Download|Put|Place|Add|Include|Embed|Display|Save|The|This|A|An)\b\s*/i;
const article = /^(?:The|This|A|An|the|this|a|an)\b/;

// ![alt](target): every "](" and its ")" is looked for once (/!\[[^\]]*\]\([^)]*\)/g read on to the same "]" from
// every "![" before it).
function withoutImages(line) {
  let from = line.indexOf('![');
  if (from < 0) return line;
  let out = '', last = 0, close = -1, paren = -1, parens = true;
  while (from >= 0) {
    if (close < from + 2) close = line.indexOf(']', from + 2);
    if (close < 0) break;
    if (line[close + 1] === '(' && parens) {
      if (paren < close + 2) paren = line.indexOf(')', close + 2);
      if (paren < 0) parens = false;
      else { out += line.slice(last, from); last = paren + 1; from = line.indexOf('![', last); continue; }
    }
    from = line.indexOf('![', from + 2);
  }
  return last ? out + line.slice(last) : line;
}
// A pattern that ends at a closing character cannot match after the last one on the line: it is only tried up to there.
const upToLast = (line, closer, pattern) => { const last = line.lastIndexOf(closer); return last < 0 ? line : line.slice(0, last + 1).replace(pattern, '') + line.slice(last + 1); };
function presentationFree(line) {
  // References are data, even when a value happens to contain a program's name.
  return upToLast(upToLast(withoutImages(line), '>', /<\/?[A-Za-z][^>]*>/g), ')', /\burl\(\s*(?:"[^"]*"|'[^']*'|[^)]*)\)/gi)
    .replace(/(["'][^"'\n]+["']\s*:\s*)(?:"[^"\n]*"|'[^'\n]*')/g, '$1');
}
function assetInputs(line) {
  // URLs name remote resources, not local executable asset operands. Mask only
  // known curl/wget output options; preserve uploads, nested programs and later
  // commands, even if they use the very same filename as the output destination.
  return presentationFree(line).replace(/\bhttps?:\/\/[^\s"'`<>()[\]{};|]+/gi, '')
    .replace(/\b(curl|wget)\b[^;|&\n]*/g, (command, program) => command.replace(program === 'curl'
      ? /\s(?:--output(?:=|\s+)|-[A-Za-z]*?o\s*)(?:"[^"\n]*"|'[^'\n]*'|[^\s;|&()<>"']+)/g
      : /\s(?:--output-document(?:=|\s+)|-[A-Za-z]*?O\s*)(?:"[^"\n]*"|'[^'\n]*'|[^\s;|&()<>"']+)/g, (output) => /\$\(|`/.test(output) ? output : ' '))
    // The digits in front of ">" are read from where they start, not again from each of them.
    .replace(/(?:(?<!\d)\d+)?>{1,2}\s*(?:"[^"\n]*"|'[^'\n]*'|[^\s;|&()<>]+)/g, (output) => /\$\(|`/.test(output) ? output : '')
    .replace(/(?:^|[;|&])\s*(?:echo|printf)\b[^;|&\n]*/g, (command, offset, text) => {
      // Literal presentation remains passive beside another command on this line.
      // Keep executable substitutions and anything handed down a pipe visible.
      if (/\$\(|`/.test(command) || text[offset + command.length] === '|') return command;
      return withoutAssetNames(command);
    });
}
// Each word that could be a program: at the start, or after ; | & ( ) { } or a quote, past if / then / do … A run
// of path characters that ended nowhere a word can end is not read again from the "{" and "}" inside it.
const commandWord = /(?:^|[;|&(){}"'`])\s*(?:(?:if|then|elif|else|do|while|until|!)\s+)*((?:[\w$~./\\-]|\$\{\w+\})+)(?=\s|["'`,()<]|$)/y;
const commandRun = /(?:^|[;|&(){}"'`])\s*(?:(?:if|then|elif|else|do|while|until|!)\s+)*(?:[\w$~./\\-]|\$\{\w+\})+/y;
function* commandWords(text) {
  let failedTo = 0;
  for (let i = 0; i < text.length; i++) {
    if (i > 0 && !';|&(){}"\'`'.includes(text[i])) continue;
    if (i < failedTo) continue;
    commandWord.lastIndex = i;
    const match = commandWord.exec(text);
    if (match) { yield match; i = Math.max(i, match.index + match[0].length - 1); continue; }
    commandRun.lastIndex = i;
    const run = commandRun.exec(text);
    if (run) failedTo = run.index + run[0].length;
  }
}
const afterBlankTick = /\s+`/y, afterBlankState = /\s+(?:is|are|was|were|lives|contains|shows|belongs|the|an?|to|of)\b/iy;
const afterBlankOperand = new RegExp(`\\s+(?:[-<$"'\`(]|[\\w$~./-]+\\.(?:${ASSET_EXTENSION})\\b)`, 'iy');
const afterBlankGit = /\s+(?:add|mv|rm)\b/y, afterBlankWord = /\s+\S/y, afterInput = /\s*</y, afterNothing = /\s*$/y;
function assetRun(line, markdown, fenced) {
  // A destination written by a tool is data, not an asset passed in to run.
  const raw = assetInputs(line);
  if (!assetText.test(raw)) return false;
  // Inspect inline code as code; on prose instructions remove only the instruction word.
  const inline = markdown && !fenced ? [...raw.matchAll(/`([^`\n]+)`/g)].map((m) => m[1]) : [];
  const proseLine = raw.trim().replace(/^[-*+]\s+/, '');
  // A real passive command (notably `open`) keeps its quoted filename arguments.
  const proseBody = passive.has(proseLine.match(/^\S+/)?.[0]) ? proseLine : proseLine.replace(instruction, '');
  const candidates = [markdown && !fenced ? proseBody : raw, ...inline];
  for (const [index, candidate] of candidates.entries()) {
    if (!assetText.test(candidate)) continue;
    const prose = markdown && !fenced && index === 0;
    const proseLead = prose && (article.test(raw.trim()) || article.test(candidate.trim()));
    // What the whole text says is asked once, not once per word.
    const modes = {};
    const makesExecutable = (cmd) => (cmd === 'chmod' || cmd === 'install') && (modes[cmd] ??= executableMode(cmd, candidate));
    let piped = null;
    // Raw punctuation exposes nested/quoted bodies, including process substitutions. No
    // shell tokenizer is used: e.g. php "$(cat logo.png)" still names both on this line.
    for (const match of commandWords(candidate)) {
      const cmd = base(match[1].replace(/^\\/, ''));
      if (!cmd || media.test(cmd) || ['true', 'false', 'echo', 'printf'].includes(cmd) || passive.has(cmd) || readers.has(cmd)) continue;
      // Quoted arguments of a passive program are still arguments, not new
      // programs. Substitutions/argv expressions retain their raw punctuation.
      if (/^["']/.test(match[0]) && match.index > 0) {
        let before = match.index - 1;
        while (before >= 0 && isSpace(candidate.charCodeAt(before))) before--;
        if (before < 0 || !'([{},;|&'.includes(candidate[before])) continue;
      }
      let after = match.index + match[0].length;
      while (after < candidate.length && '"\'`'.includes(candidate[after])) after++;
      const rest = (pattern) => { pattern.lastIndex = after; return pattern.test(candidate); };
      if (prose && match.index === 0 && /^[A-Z][a-z]+$/.test(cmd) && rest(afterBlankTick)) continue;
      if (prose && match.index === 0 && !runner.test(cmd) && !wrapper.test(cmd) && /^[A-Za-z]+$/.test(cmd)
        && (/^(?:image|logo|font|asset|media|icon|picture|illustration)$/i.test(cmd) || rest(afterBlankState))) continue;
      // An article-led description is prose, but never skip the whole line: code
      // later in that same line must still be inspected. A code-shaped first
      // operand also survives ("The php <(cat logo.png)" is still reviewable).
      if (proseLead && match.index === 0 && (article.test(cmd) || !rest(afterBlankOperand))) continue;
      if (cmd === 'git' && rest(afterBlankGit)) continue;
      if (cmd === 'chmod' && !makesExecutable(cmd)) continue;
      // The raw line already names an asset. Any remaining command-shaped program
      // is reviewable, even when other operands precede the asset.
      if (runner.test(cmd) || wrapper.test(cmd) || cmd === 'busybox' || makesExecutable(cmd)
        || rest(afterBlankWord)
        || rest(afterInput) || rest(afterNothing) && (piped ??= /[|>]/.test(candidate))) return true;
    }
    // A reader redirecting into a program is command evidence even if the program is
    // unknown. Plain file output and ordinary cat/head/tail/xxd stay passive.
    if (readerText.test(candidate) && />\s*(?:>\(|\$\()/.test(candidate)) return true;
  }
  return false;
}

// ── A program whose name is only known when the script runs (S-09-runtime-command) ──
// $C -o x https://…, then sh x: no pattern can name what $C is. Where shell text does that and later runs a file,
// the two places are reported for a person to read. Shell text is a shell script (by its name, its first line, or
// because the package runs it with sh / bash / source), a file with no extension and no first line of another
// language, and in Markdown and text files a fenced block that names no language or a shell one, and inline code.
// Prose is never read this way, nor is another language's code.
const SHELL_FILE = /\.(?:sh|bash|zsh|ksh|dash|command)$/i;
const SHELL_SHEBANG = /^#![^\n]*\b(?:ba|z|k|da)?sh\b/;
const BUILD_FILE = /(?:^|\/)(?:(?:GNU)?[Mm]akefile|Dockerfile[^/]*|Containerfile[^/]*)$/;
const SHELL_FENCE = /^(?:|!|sh|bash|shell|zsh|ksh|dash|console|terminal|shell-?session|sh-session|shellscript)$/i;
const shellRunOf = /\b(?:(?:ba|z|k|da)?sh|source)\s{1,4}(?:-[\w-]{1,20}\s{1,4}){0,4}["']?([\w$~./-]{1,200})|(?:^|[\s;&|(])\.\s{1,4}["']?([\w$~./-]{1,200})/g;
// Made of expansions only ($NAME, ${…}, $1, $@), with at most word characters glued on: $C, "$A$B", c$X.
const BUILT_WORD = /^\w*(?:\$(?:\w+|[@*]|\{[^}]*\}\w*))+$/;
// The next word of a statement in another language ($x = 1, $a .= "b", $o -> m): not a command's argument.
const OPERATOR = /^(?:[-+*/.%|&^]?=|=>|={2,3}|->|[-+*/%.<>!?:,]|\+\+|--)$/;
function shellContext(file, shellRuns) {
  if (SHELL_FILE.test(file.path) || SHELL_SHEBANG.test(file.text) || shellRuns.has(base(file.path))) return true;
  return !base(file.path).includes('.') && !file.text.startsWith('#!') && !BUILD_FILE.test(file.path);
}
// A command that begins with $(…) or `…`: what runs is that command's output, unless it only looks a program up
// (which, command -v) or only finds the folder of a program that is named.
function substitutionBuilt(t, needsArguments) {
  const text = t.join(' ');
  let end;
  // ``` is a fence written inside a script's text, not a substitution.
  if (text[0] === '`') { end = text.indexOf('`', 1); if (end <= 1) return false; }
  else { let depth = 0; end = -1; for (let i = 1; i < text.length; i++) { if (text[i] === '(') depth++; else if (text[i] === ')' && --depth === 0) { end = i; break; } } }
  const inner = (end < 0 ? text.slice(text[0] === '`' ? 1 : 2) : text.slice(text[0] === '`' ? 1 : 2, end)).trim();
  if (/^(?:which|command\s+-v|type(?:\s+-[pP])?)\s+[\w./+-]+$/.test(inner)) return false;
  const after = end < 0 ? '' : text.slice(end + 1), blank = after.search(/\s/), tail = blank < 0 ? after : after.slice(0, blank);
  if (tail.includes('/') && base(tail) && !/[$`]/.test(base(tail))) return false;
  // $('…').method(…) is another language's call, not a shell substitution.
  if (tail.startsWith('.') || tail.startsWith('[')) return false;
  return !needsArguments || blank >= 0 && after.slice(blank).trim() !== '';
}
// The commands of one line of shell text: split at ; | & only outside quotes, $( … ), backticks and [[ … ]], and cut
// at a comment. `state` carries from line to line what a line leaves open: a quoted text that goes on (the lines
// of a jq or awk program are not commands), and a here-document until its closing word. A quote left open for
// more than 400 lines is taken for a stray one and forgotten.
const HEREDOC = /<<-?\s*(?:"([^"\s]+)"|'([^'\s]+)'|\\?([A-Za-z_][\w.-]*))/;
function shellStatements(line, state = {}) {
  if (state.heredoc) { if (line.trim() === state.heredoc) state.heredoc = null; return []; }
  const out = [], stack = [];
  let start = 0, i = 0, tail = false;
  if (state.quote) {
    // Still inside the text a line above opened: nothing here is a command until it closes.
    let close = -1;
    for (let k = 0; k < line.length; k++) { if (line[k] === '\\' && state.quote === '"') { k++; continue; } if (line[k] === state.quote) { close = k; break; } }
    if (close < 0) { if (++state.lines > 400) state.quote = null; return []; }
    // What follows the closing quote, up to the next separator, is the rest of the command the text belongs to.
    state.quote = null; i = start = close + 1; tail = true;
  }
  const top = () => stack[stack.length - 1];
  for (; i < line.length; i++) {
    const c = line[i], inside = top();
    if (inside === "'") { if (c === "'") stack.pop(); continue; }
    if (c === '\\') { i++; continue; }
    if (inside === '"') {
      if (c === '"') stack.pop();
      else if (c === '$' && line[i + 1] === '(') { stack.push('('); i++; }
      else if (c === '`') stack.push('`');
      continue;
    }
    if (stack.length > 64) return [];
    if (c === "'" || c === '"') { stack.push(c); continue; }
    if (c === '`') { if (inside === '`') stack.pop(); else stack.push('`'); continue; }
    if (c === '(') { stack.push('('); continue; }
    if (c === ')') { if (inside === '(') stack.pop(); continue; }
    if (c === '[' && line[i + 1] === '[' && (i === 0 || isSpace(line.charCodeAt(i - 1)))) { stack.push('['); i++; continue; }
    if (c === ']' && line[i + 1] === ']' && inside === '[') { stack.pop(); i++; continue; }
    if (stack.length) continue;
    if (c === '#' && (i === 0 || isSpace(line.charCodeAt(i - 1)))) { out.push(line.slice(start, i)); start = line.length; break; }
    // 2>&1 and &> are where output goes, not the end of a command.
    if (c === '&' && (line[i - 1] === '>' || line[i - 1] === '<' || line[i + 1] === '>')) continue;
    if (c === ';' || c === '|' || c === '&' || c === '\n') { out.push(line.slice(start, i)); start = i + 1; }
  }
  if (start < line.length) out.push(line.slice(start));
  if (tail) out.shift();
  const open = stack.find((q) => q === '"' || q === "'");
  if (open) { state.quote = open; state.lines = 0; }
  const heredoc = HEREDOC.exec(line);
  if (heredoc && !open) state.heredoc = heredoc[1] || heredoc[2] || heredoc[3];
  return out;
}
/** What one command of shell text is to this rule: 'run' (a file is run), 'built' (its program is only known at run time), or null. */
const SUBSTITUTED_VALUE = /^(?:(?:export|local|readonly|declare|typeset)\s+(?:-\w+\s+)*)?[A-Za-z_]\w*=["']?(?:\$\(|`)/;
// A program given by its path: ./x, ../x, ~/x, $DIR/x, or /a/b (one segment after "/" is as often a pattern or an
// option of another tool as a program), made of path characters only.
const PROGRAM_PATH = /^(?:\.{1,2}\/|~\/|\$\{?\w+\}?\/|\/[\w.+@%-]+\/)[\w.+@%~/${}-]*$/;
function runtimeKind(command, variables, settled, needsArguments, backticks) {
  // NAME=$(…) assigns a command's output: the words inside it are not this line's program.
  if (SUBSTITUTED_VALUE.test(command)) return null;
  // Where output goes is not a word of the command (… >/dev/null 2>&1).
  const tokens = tokenize(command.replace(/(?:(?<!\d)\d+)?(?:>>?|<)&?\s*(?:"[^"]*"|'[^']*'|[^\s;|&()<>]+)/g, ' '));
  let lead = unwrap(tokens).tokens;
  while (lead.length && (lead[0] === '$' || KEYWORD.test(lead[0]))) lead = unwrap(lead.slice(1)).tokens;
  // A backtick at the start is a substitution in a shell script; in a block that names no language, and in
  // Markdown generally, it is as often the start of inline code.
  if (/^\$\(/.test(lead[0] || '') || backticks && /^`/.test(lead[0] || '')) return substitutionBuilt(lead, needsArguments) ? 'built' : null;
  if (/^`/.test(lead[0] || '')) return null;
  const seen = commandReading(tokens, variables), t = seen.t, word = t[0];
  if (word === undefined) return null;
  const name = base(word);
  if (seen.dynamic) {
    if (!BUILT_WORD.test(word) || t[1] !== undefined && OPERATOR.test(t[1]) || needsArguments && t.length < 2) return null;
    // A flag the file only ever sets to literal words (if $verbose; then …) is one of those words.
    const names = [...word.matchAll(EXPANSION)].map((m) => m[1] || m[2]);
    const onlyNames = !/[$`]/.test(word.replace(EXPANSION, ''));
    if (onlyNames && names.length && names.every((n) => settled(n)) && expansions(word, variables() || new Map()).length) return null;
    return 'built';
  }
  // eval "$x" and sh -c "$x" run text that is built at run time.
  if (name === 'eval') return /[$`]/.test(t.slice(1).join(' ')) ? 'built' : null;
  if (runner.test(name)) {
    const inline = t.findIndex((v, i) => i > 0 && /^-[A-Za-z]*c$/.test(v));
    if (SHELL_RUNNER.test(name) && inline > 0 && t.slice(1, inline).every((v) => v.startsWith('-'))) return /[$`]/.test(t.slice(inline + 1).join(' ')) ? 'built' : null;
    // An interpreter with a file: not text given inline (-c, -e) and not a module (-m).
    // In inline code a lone "." is as often the end of a sentence as the shell's "source".
    const file = t.findIndex((v, i) => i > 0 && !v.startsWith('-'));
    return file > 0 && !/^-[A-Za-z]*[cem]$/.test(t[file - 1]) && !(needsArguments && name === '.') ? 'run' : null;
  }
  // A program given by its path. In inline code a path by itself names a file; with an argument it is a command.
  return PROGRAM_PATH.test(word) && name && !/[$`]/.test(name) && (!needsArguments || t.length > 1) ? 'run' : null;
}

// Join continuations while retaining the original first physical line as evidence. A joined line is cut at
// `max` characters, as a physical one is before it is read (lib/skills/scan.js maxLineChars), and reported
// through `long`: the checks below are sized for lines of that length, and a line that was cut makes the scan
// incomplete.
const fenceMarker = /^\s*(`{3,}|~{3,})/;
function logicalLines(text, markdown, max, long) {
  const result = []; let value = '', first = 1;
  const lines = text.split('\n');
  // `count`: how many written lines the joined one is made of.
  const push = (line, count) => {
    if (value.length > max) { long?.(line); value = value.slice(0, max); }
    result.push({ text: value, line, count });
  };
  for (const [index, line] of lines.entries()) {
    // Fence syntax belongs to the physical Markdown line. Neither its info
    // string nor a preceding continuation may absorb the adjacent code line.
    if (markdown && fenceMarker.test(line)) {
      if (first < index + 1) push(first, index + 1 - first);
      value = line.endsWith('\r') ? line.slice(0, -1) : line; push(index + 1, 1);
      value = ''; first = index + 2; continue;
    }
    const piece = line.endsWith('\r') ? line.slice(0, -1) : line;
    const full = value.length > max;
    // Past the cut nothing more is kept, but the line still ends where its last backslash stops.
    if (!full) value += piece;
    if (index < lines.length - 1 && (full ? piece : value).endsWith('\\')) { if (!full) value = value.slice(0, -1); continue; }
    push(first, index + 2 - first); value = ''; first = index + 2;
  }
  if (value) push(first, lines.length + 1 - first);
  return result;
}

// ── A path as the shell reads it (S-07-persistent-write, S-10-sensitive-path, S-11-exfiltration) ──
// ~/.s''sh/id_rsa, ~/.ss"h"/id_rsa, ~/.ssh\/id_rsa, "$HOME"/.ssh/id_rsa and ${HOME}/.ssh/id_rsa are one path to the
// shell, and so is a path or a name continued over a line with a backslash. The rules that look for a path, a name
// or an option on a line (lib/skills/scan.js) are also asked about the line as the shell reads it, in shell text
// only (as S-09-runtime-command defines it above: a shell script, a fenced block of a Markdown file that names no
// language or a shell one, inline code). Prose and other languages' code are never read this way: there a quote is
// as often the language's own as part of a path.
const MARKDOWN_FILE = /\.(?:md|markdown|mdx|txt)$/i;
const BRACED = /\$\{([A-Za-z_]\w*)\}/g;
const INLINE_CODE = /`([^`\n]+)`/g;
const pathReading = (s) => { const plain = shellWord(s); return plain.includes('${') ? plain.replace(BRACED, '$$$1') : plain; };

/** The names of the files a package runs with a shell (sh x, bash x, source x, . x): shell text, whatever they are called. */
export function shellRunNames(files) {
  const names = new Set();
  for (const file of files) for (const m of file.text.matchAll(shellRunOf)) names.add(base(shellWord(m[1] || m[2])));
  return names;
}

/**
 * What the shell reads on the lines of one file, where that is not what is written. By written line (from 1):
 * `own`, the readings of that line (the whole line in a script or a shell block, each piece of inline code in
 * prose), and on the first line of a command continued with backslashes `joined`, the readings of the lines joined,
 * with `count`, how many lines that is. A line the shell reads as it is written has no entry.
 * @param {{ path: string, text: string }} file
 * @param {() => Set<string>} shellRuns shellRunNames of the package, asked only for a file whose name and first line say nothing
 * @param {number} [maxLineChars] a joined line is read up to this length
 * @returns {Map<number, { own: string[], joined: string[] | null, count: number }>}
 */
export function shellPathReadings(file, shellRuns, maxLineChars = 20_000) {
  const out = new Map();
  // Without a quote, a backslash or a brace every line is read as it is written, and none is joined.
  if (!QUOTING.test(file.text) && !file.text.includes('${')) return out;
  const markdown = MARKDOWN_FILE.test(file.path);
  if (!markdown && !(SHELL_FILE.test(file.path) || SHELL_SHEBANG.test(file.text) || shellContext(file, shellRuns()))) return out;
  const written = file.text.split('\n');
  let fence = null, fenceShell = false;
  for (const { text, line, count } of logicalLines(file.text, markdown, maxLineChars, null)) {
    if (markdown) {
      const marker = fenceMarker.exec(text)?.[1];
      if (marker) {
        if (!fence) { fence = marker; fenceShell = SHELL_FENCE.test(text.trim().slice(marker.length).trim().split(/\s/)[0]); }
        else if (marker[0] === fence[0] && marker.length >= fence.length) fence = null;
        continue;
      }
      if (fence && !fenceShell) continue;
    }
    const whole = !markdown || !!fence;
    // The pieces of a line that are shell text: all of them when `always`, else those the shell reads another way.
    const read = (s, always) => {
      const readings = [];
      for (const piece of whole ? [s] : [...s.matchAll(INLINE_CODE)].map((m) => m[1])) {
        const plain = pathReading(piece);
        if (always || plain !== piece) readings.push(plain);
      }
      return readings;
    };
    for (let k = 0; k < count; k++) {
      const piece = written[line - 1 + k] ?? '';
      const own = read(piece.endsWith('\r') ? piece.slice(0, -1) : piece, false);
      if (own.length) out.set(line + k, { own, joined: null, count: 1 });
    }
    if (count > 1) {
      const joined = read(text, true);
      if (joined.length) out.set(line, { own: out.get(line)?.own || [], joined, count });
    }
  }
  return out;
}

/**
 * The line pass. Each line is read as it is written and as the shell reads it (quotes and backslashes gone), so
 * c''url and s"h" name what they run.
 * @param {{ path: string, text: string }[]} files
 * @param {{ maxLineChars?: number, long?: (at: { file: string, line: number }) => void }} [o] `long` is told each
 *   joined line that was cut at `maxLineChars`
 */
export function shellReviewFindings(files, { maxLineChars = 20_000, long = null } = {}) {
  let download = null, run = null;
  const hits = [];
  // Every file the package runs with a shell is shell text, whatever its name says.
  const shellRuns = shellRunNames(files);
  for (const file of files) {
    const markdown = MARKDOWN_FILE.test(file.path);
    const shell = !markdown && shellContext(file, shellRuns);
    let fence = null, fenceShell = false, fenceLabel = '', built = null, reported = false, known = null, sure = null, open = {};
    const variables = () => (known ??= literalVariables(file.text));
    const settled = (name) => (sure ??= settledVariables(file.text))(name);
    for (const { text: line, line: lineNo } of logicalLines(file.text, markdown, maxLineChars, long && ((at) => long({ file: file.path, line: at })))) {
      // Only the file's own shebang is excluded, not comments, examples or quoted text.
      if (lineNo === 1 && line.startsWith('#!')) continue;
      if (markdown) {
        const marker = fenceMarker.exec(line)?.[1];
        if (marker) {
          if (!fence) { fence = marker; fenceLabel = line.trim().slice(marker.length).trim().split(/\s/)[0]; fenceShell = SHELL_FENCE.test(fenceLabel); open = {}; }
          else if (marker[0] === fence[0] && marker.length >= fence.length) fence = null;
          continue;
        }
      }
      const location = { file: file.path, line: lineNo, evidence: line.trim() };
      const plain = shellWord(line), code = !markdown || !!fence;
      if (!download && (downloadText(line) || plain !== line && downloadText(plain))) download = location;
      if (!run && (rawRun(line, code, plain) || plain !== line && rawRun(plain, code, plain))) run = location;
      const names = shellNames(line);
      if (assetRun(line, markdown, !!fence) || names !== line && assetRun(names, markdown, !!fence)) hits.push({ ruleId: 'S-09-asset-exec', ...location });
      if (!reported) {
        const texts = shell || markdown && fence && fenceShell ? [line] : markdown && !fence ? [...line.matchAll(/`([^`\n]+)`/g)].map((m) => m[1]) : [];
        for (const text of texts) for (const part of shellStatements(text, text === line ? open : {})) {
          // A function's first command stands after its header: name() { command.
          const command = part.trim().replace(/^(?:function\s+[A-Za-z_]\w*\s*(?:\(\))?|[A-Za-z_]\w*\s*\(\))\s*\{?\s*/, '');
          if (!command) continue;
          const kind = runtimeKind(command, variables, settled, text !== line, shell || text === line && fenceLabel !== '');
          if (kind === 'run' && built) {
            reported = true;
            hits.push({ ruleId: 'S-09-runtime-command', file: built.file, line: built.line, locations: { command: built, run: location },
              evidence: `${built.file}:${built.line} ${built.evidence} → ${location.file}:${location.line} ${location.evidence}` });
            break;
          }
          if (kind === 'built') built ??= location;
        }
      }
      // Retain the precise pipe-through-tee evidence from 1.6. It is additional
      // evidence; the two catch-alls above never depend on this command parser.
      const parts = reviewParts(line); let pipedDownload = false;
      for (let i = 0; i < parts.length; i += 2) {
        const raw = parts[i].trim().replace(/^(?:(?:if|then|elif|else|do|while|until|!)\s+)+/, '');
        const { tokens: t } = unwrap(tokenize(raw)), cmd = base(t[0]);
        if (pipedDownload && runner.test(cmd)) hits.push({ ruleId: 'S-08-remote-pipe', ...location });
        pipedDownload = parts[i + 1] === '|' && (/^(?:curl|wget)$/.test(cmd) || pipedDownload);
      }
    }
  }
  if (download && run) hits.push({ ruleId: 'S-08-download-run', file: download.file, line: download.line,
    locations: { download, run }, evidence: `${download.file}:${download.line} ${download.evidence} → ${run.file}:${run.line} ${run.evidence}` });
  return hits;
}
