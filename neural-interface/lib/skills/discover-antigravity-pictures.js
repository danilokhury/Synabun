// Recognise a picture without opening it. Raster framing and metadata are checked by
// inspectAsset in the scanner. SVG must occupy the entire UTF-8 document.
import { parse, valid } from 'node-html-parser';

const EXEC_DIR = /(?:^|\/)(?:bin|hooks|scripts|sidecars)\//i;
const PROGRAM = /\.(?:[cm]?[jt]sx?|py|sh|bash|zsh|rb|pl|lua|ps1|cmd|bat|go|rs|java|cs|exe|dll|wasm|jar|so|dylib)$/i;
const ARCHIVE = /\.(?:zip|tgz|gz|tar|7z|rar|bz2|xz|zst)$/i;
const IMAGE = /\.(?:svg|png|jpe?g|gif|webp|ico)$/i;
const CONFIG = /(?:^|\/)(?:plugin|hooks|mcp_config|mcp|\.mcp|package)\.json$/i;
const SIGNATURES = [['89504e470d0a1a0a', 'png'], ['ffd8ff', 'jpg'], ['474946383761', 'gif'], ['474946383961', 'gif'], ['00000100', 'ico']];

function picture(file) {
  const b = file.bytes;
  const head = b.subarray(0, 12).toString('hex');
  for (const [signature, format] of SIGNATURES) {
    if (head.startsWith(signature)) return { format };
  }
  if (head.startsWith('52494646') && head.endsWith('57454250')) return { format: 'webp' };
  if (!b.subarray(0, 1024).toString().trimStart().startsWith('<')) return null;
  let text;
  try { text = new TextDecoder('utf8', { fatal: true }).decode(b).trim().replace(/^<\?xml\s[^?]*\?>\s*/, '').replace(/<!--[^]*?-->/g, '').trim(); } catch { return null; }
  if (!/^<svg(?:\s|\/?>)/.test(text) || !/(?:<\/svg>|\/>)$/.test(text)) return null;
  if (!valid(text)) return null;
  const nodes = parse(text).childNodes;
  if (nodes.length !== 1 || nodes[0].rawTagName !== 'svg') return null;
  return { format: 'svg', active: /<(?:[\w.-]+:)?script\b|\son[\w:-]+\s*=/i.test(text) };
}

export function classifyPluginPictures(files) {
  const candidates = new Map();
  const sources = [];
  const commands = [];
  for (const file of files) {
    const type = picture(file);
    const imageName = IMAGE.test(file.path);
    const script = file.executable || EXEC_DIR.test(file.path) || PROGRAM.test(file.path) || file.bytes.subarray(0, 2).toString() === '#!';
    if (type || imageName) {
      const executable = script || ARCHIVE.test(file.path);
      candidates.set(file.path, { ...type, invalid: !type, executable, blocked: !type || executable });
    }
    if (type && imageName && !script) continue;
    const config = CONFIG.test(file.path);
    if (!config && !script && !/SKILL\.md$/.test(file.path)) continue;
    if (file.bytes.includes(0)) continue;
    let source = file.bytes.toString();
    if (file.path.endsWith('.json')) {
      try {
        const doc = JSON.parse(source);
        if (file.path === 'plugin.json') delete doc.logo;
        source = JSON.stringify(doc, (key, value) => {
          if (['command', 'args', 'scripts', 'exec', 'entrypoint'].includes(key)) commands.push(JSON.stringify(value));
          return value;
        });
      } catch { /* inspect the original text */ }
    }
    if (script) {
      for (const line of source.split('\n')) {
        if (/(?<![\w.-])(?:exec|spawn|source|require|import|node|bash|sh|python[23]?|ruby|perl|powershell|execFile)(?:Sync)?\b/i.test(line)) commands.push(line);
      }
    }
    sources.push(source);
  }
  // References can be relative to a script's directory. Ambiguous basenames and
  // mentions in configuration are conservatively treated as executable uses.
  let budget = 128 * 1024 * 1024;
  for (const [path, info] of candidates) {
    if (info.blocked) continue;
    const name = path.split('/').pop();
    const mentions = source => {
      budget -= source.length;
      return budget < 0 || source.includes(name);
    };
    info.blocked = sources.some(mentions);
    if (info.blocked && commands.some(mentions)) info.executable = true;
  }
  return candidates;
}
