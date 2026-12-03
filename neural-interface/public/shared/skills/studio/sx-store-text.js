import { html } from './sx-dom.js';

const spellings = new Map((
  'AWS GCP API SDK CLI MCP LSP UI UX AI ML LLM CI CD PR QA DB SQL JSON YAML XML CSV PDF HTML CSS HTTP HTTPS URL ' +
  'SSH SSO JWT OAuth IDE OS iOS macOS GitHub GitLab JavaScript TypeScript PostgreSQL MongoDB GraphQL DevOps ' +
  'K8s S3 EC2 VS npm PHP C# DOCX PPTX XLSX SEO CRM ERP SaaS IoT AR VR 3D GPU CPU'
).split(' ').map(name => [name.toLowerCase(), name]));

export function readableTitle(name = '') {
  if (!name) return '';
  if (/[\p{Lu}\s]/u.test(name)) return name;
  return name.split(/[-_.\/]+/u).filter(Boolean).map(word =>
    spellings.get(word.toLowerCase()) ?? word.replace(/^./u, c => c.toUpperCase())
  ).join(' ');
}

// Only template literals below create markup. Catalog tokens stay escaped.
function inline(line) {
  const tokens = /(!?)\[([^\]]*)\]\(([^)\s]+)\)|`([^`]+)`|\*\*([^*]+)\*\*|\*([^*]+)\*|_([^_]+)_/g;
  const out = [];
  let start = 0;
  for (const match of line.matchAll(tokens)) {
    const [, image, label, href, code, bold, italic, underscore] = match;
    out.push(line.slice(start, match.index));
    if (href && !image) {
      let url;
      try { url = new URL(href); } catch { /* Keep the label. */ }
      out.push(url?.protocol === 'https:' ? html`<a href="${url.href}" target="_blank" rel="noopener">${label}</a>` : label);
    } else if (code) out.push(html`<code>${code}</code>`);
    else if (bold) out.push(html`<strong>${bold}</strong>`);
    else if (italic || underscore) out.push(html`<em>${italic || underscore}</em>`);
    start = match.index + match[0].length;
  }
  return html`${out}${line.slice(start)}`;
}

export function overviewMarkdown(source, title) {
  const blocks = [];
  let lines = [], type = '';
  function flush() {
    if (!lines.length && type !== 'code') return;
    const entries = () => lines.map(line => html`<li>${inline(line)}</li>`);
    if (type === 'ol') blocks.push(html`<ol>${entries()}</ol>`);
    else if (type === 'ul') blocks.push(html`<ul>${entries()}</ul>`);
    else if (type === 'code') blocks.push(html`<pre><code>${lines.join('\n')}</code></pre>`);
    else blocks.push(html`<p>${inline(lines.join(' '))}</p>`);
    lines = [];
    type = '';
  }
  let first = true;
  for (const line of source.split(/\r?\n/)) {
    if (/^\s*```/.test(line)) {
      const closing = type === 'code';
      flush();
      type = closing ? '' : 'code';
      first = false;
    } else if (type === 'code') lines.push(line);
    else if (!line.trim()) flush();
    else {
      const heading = line.match(/^#{1,6}\s+(.+)/);
      if (heading) {
        flush();
        if (!first || heading[1].trim().toLowerCase() !== title.toLowerCase()) blocks.push(html`<h3>${inline(heading[1])}</h3>`);
      } else {
        const list = line.match(/^\s*([-+*]|\d+\.)\s+(.+)/);
        const next = list ? (/\d/.test(list[1]) ? 'ol' : 'ul') : 'p';
        if (type !== next) flush();
        type = next;
        lines.push(list ? list[2] : line.trim());
      }
      first = false;
    }
  }
  flush();
  return html`${blocks}`;
}
