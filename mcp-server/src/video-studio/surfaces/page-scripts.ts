// Only JSON values cross into the page. The key also identifies this read in the fixture driver.
import type { MapTarget } from '../contracts.js';
import { resolveTarget, variants } from './map.js';

export const expression = (key: string, args: unknown, body: string) =>
  `(/*vs:${key}*/(async (p) => { ${body} })(${JSON.stringify(args)}))`;

const search = `
  const norm = s => String(s || '').trim().replace(/\\s+/g, ' ');
  const match = (s, pattern, prefix = false) => {
    const rx = /^\\/(.*)\\/([imu]*)$/.exec(pattern);
    return rx ? new RegExp(rx[1], rx[2]).test(s) : prefix ? s.startsWith(pattern) : s === pattern;
  };
  const fits = (ss, patterns, prefix = false) => !patterns.length || patterns.some(p => ss.some(s => match(s,p,prefix)));
  const texts = el => [norm(el.innerText || el.textContent), norm(el.getAttribute('aria-label')), norm(el.title)];
  const accLabel = el => texts(el)[1] || texts(el)[0];
  const matches = (el,t) => fits([texts(el)[0]],t.text) && fits([accLabel(el)],t.label) && fits([accLabel(el)],t.prefix,true);
  const rankBest = (candidates, t) => {
    // Prefer the page's locale when two translations coexist. Equal-ranked controls remain ambiguous.
    const rank=el=>[[t.text,texts(el)[0],false],[t.label,accLabel(el),false],[t.prefix,accLabel(el),true]]
      .reduce((sum,[values,value,prefix])=>sum+(values.length?values.findIndex(p=>match(value,p,prefix)):0),0);
    const best=candidates.reduce((min,el)=>Math.min(min,rank(el)),Infinity);
    return candidates.filter(el=>rank(el)===best);
  };
  const find = (root,t) => rankBest(Array.from(root.querySelectorAll(t.selector)).filter(el=>matches(el,t)), t);
`;
const layout = `
  const isFileInput = el => el.tagName === 'INPUT' && String(el.getAttribute?.('type') || el.type || '').toLowerCase() === 'file';
  const laidOut = el => {
    if (el.closest?.('[inert],[hidden]')) return false;
    if (isFileInput(el)) return true;
    if (typeof el.getBoundingClientRect === 'function') {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    }
    return true;
  };
`;
const clickToExpand = `
  const expandEl = el => {
    const mouse = type => typeof MouseEvent === 'function' &&
      el.dispatchEvent?.(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0 }));
    mouse('mousedown');
    el.focus?.();
    if (typeof FocusEvent === 'function') el.dispatchEvent?.(new FocusEvent('focusin', { bubbles: true }));
    else if (typeof Event === 'function') el.dispatchEvent?.(new Event('focusin', { bubbles: true }));
    mouse('mouseup');
    if (typeof el.click === 'function') el.click();
    else mouse('click');
  };
`;
export type ResolvedTarget = ReturnType<typeof resolveTarget>;
export interface Scope {
  selector: string;
  index: number;
  url?: string;
}
export function mark(
  target: ResolvedTarget,
  guards: ResolvedTarget[],
  token: string,
  hosts: string[],
  scope?: Scope,
  compact?: string,
  compactIfMissing = false,
) {
  return expression(
    'mark',
    { target, guards, token, hosts, scope, ...(compact ? { compact, compactIfMissing } : {}) },
    search + layout + `
    if (location.protocol !== 'https:' || location.port || !p.hosts.includes(location.hostname) || (p.scope?.url && location.href !== p.scope.url)) return 'missing';
    const root = p.scope ? document.querySelectorAll(p.scope.selector)[p.scope.index] : document;
    if (!root) return 'missing';
    const matched = Array.from(root.querySelectorAll(p.target.selector)).filter(el=>matches(el,p.target));
    const found = rankBest(matched.filter(laidOut), p.target);
    if (found.length !== 1) {
      const isCompact = !!(p.compact && document.querySelector(p.compact));
      if (!found.length && ((matched.length && (isCompact || matched.some(el => el.closest?.('[inert],[hidden]')))) || (p.compactIfMissing && isCompact))) {
        return 'collapsed';
      }
      return 'missing';
    }
    const el = found[0], control = el.closest('a,button,[role="button"],[role^="menuitem"]') || el;
    for (const g of p.guards) {
      if (!g.text.length && (el.closest(g.selector) || control.querySelector(g.selector))) return 'forbidden';
      if (g.text.length && [el, control, ...control.querySelectorAll('[aria-label]')].some(e =>
        fits(texts(e), g.text) && (!g.selector || e.closest(g.selector)))) return 'forbidden';
    }
    el.setAttribute('data-vs',p.token);
    return 'marked';
  `,
  );
}
export function readState() {
  return expression(
    'readState',
    {},
    `const visible=s=>Array.from(document.querySelectorAll(s)).some(el=>el.getClientRects().length);
     const wall=visible('input[type="password"],input[autocomplete="one-time-code"]')?'login':
       visible('iframe[src*="recaptcha"][src*="/bframe"],iframe[title*="challenge" i][src*="captcha"]')?'challenge':null;
     return {url:location.href,visibility:document.visibilityState,locale:document.documentElement.lang || 'en',wall};`,
  );
}
export function dialogs(known: { name: string; target: ResolvedTarget }[]) {
  return expression(
    'dialogs',
    known,
    search + `
    const all = Array.from(new Set([...document.querySelectorAll('dialog[open], [role="dialog"], mat-dialog-container'),
      ...p.flatMap(d => find(document,d.target))])).filter(el => el.getClientRects().length);
    return all.filter(el => !all.some(other => el !== other && el.contains(other))).map(el => ({
      name:p.find(d => el.matches(d.target.selector) && matches(el,d.target))?.name || null,
      title:norm(el.getAttribute('aria-label') || el.querySelector('h1,h2,h3')?.textContent || el.textContent).slice(0,240)
    }));
  `,
  );
}
export function editorText(selector: string, paste?: string) {
  return expression(
    paste === undefined ? 'editorText' : 'pasteText',
    { selector, paste },
    `
    const el = document.querySelector(p.selector);
    if (!el?.isContentEditable) return null;
    const lexical = el.hasAttribute('data-lexical-editor');
    const read = () => {
      if (lexical && el.children.length) {
        return Array.from(el.children, c => (c.textContent || '').replace(/\\r\\n/g, '\\n')).join('\\n');
      }
      return (el.innerText || '').replace(/\\r\\n/g, '\\n');
    };
    if (p.paste !== undefined) {
      el.focus();
      const range = document.createRange(); range.selectNodeContents(el);
      const sel = getSelection(); sel.removeAllRanges(); sel.addRange(range);
      if (lexical) {
        document.dispatchEvent(new Event('selectionchange'));
        await new Promise(r => setTimeout(r, 20));
        el.dispatchEvent(new InputEvent('beforeinput', { inputType: 'deleteContentBackward', bubbles: true, cancelable: true }));
        await new Promise(r => setTimeout(r, 20));
      } else {
        document.execCommand('delete', false);
      }
      const dt = new DataTransfer(); dt.setData('text/plain', p.paste);
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
      if (lexical) await new Promise(r => setTimeout(r, 40));
    }
    return read();
  `,
  );
}
export function expandComposer(whenSelector: string, targetSelector: string) {
  return expression(
    'expandComposer',
    { whenSelector, targetSelector },
    clickToExpand + `
    const compact = document.querySelector(p.whenSelector);
    if (!compact) return false;
    const el = document.querySelector(p.targetSelector);
    if (!el) return false;
    expandEl(el);
    await new Promise(r => setTimeout(r, 100));
    return true;
  `,
  );
}
export function openMenu(selector: string, focusSelector?: string, whenSelector?: string) {
  return expression(
    'openMenu',
    { selector, focusSelector, ...(whenSelector ? { whenSelector } : {}) },
    clickToExpand + `
    const el = document.querySelector(p.selector);
    if (!el) return false;
    const focusEl = p.focusSelector ? document.querySelector(p.focusSelector) : null;
    const collapsed = el.closest?.('[hidden],[inert],form[data-compact-mode]') || (p.whenSelector && document.querySelector(p.whenSelector));
    if (focusEl && collapsed) {
      expandEl(focusEl);
      await new Promise(r => setTimeout(r, 100));
    }
    el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
    el.click();
    await new Promise(r => setTimeout(r, 100));
    document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, button: 0 }));
    return true;
  `,
  );
}
// The menu a trigger opened, found through the trigger's own aria-controls (Base UI renders it in a portal
// outside the response). 'open' marks the menu with data-vs; 'closed' when the trigger controls no open menu.
export function controlledMenu(selector: string, token: string, hosts: string[], url?: string) {
  return expression(
    'controlledMenu',
    { target: { selector }, token, hosts, url },
    `
    if (location.protocol !== 'https:' || location.port || !p.hosts.includes(location.hostname) || (p.url && location.href !== p.url)) return 'missing';
    const trigger = document.querySelector(p.target.selector);
    if (!trigger) return 'missing';
    const id = trigger.getAttribute('aria-controls');
    const menu = trigger.getAttribute('aria-expanded') === 'true' && id ? document.getElementById(id) : null;
    if (!menu || menu.getAttribute('role') !== 'menu') return 'closed';
    const by = menu.getAttribute('aria-labelledby');
    if (by && trigger.id && by !== trigger.id) return 'closed';
    menu.setAttribute('data-vs', p.token);
    return 'open';
  `,
  );
}
// The index of the last response that holds a result, or -1.
export function lastResult(selector: string, mediaSelector: string) {
  return expression(
    'lastResult',
    { selector, mediaSelector },
    `
    const all = Array.from(document.querySelectorAll(p.selector));
    for (let i = all.length - 1; i >= 0; i--) if (all[i].querySelector(p.mediaSelector)) return i;
    return -1;
  `,
  );
}
export function count(selector: string, readyOnly = false) {
  return expression(
    'count',
    { selector, readyOnly },
    `
    const nodes=Array.from(document.querySelectorAll(p.selector));
    return p.readyOnly && nodes.some(el => el.querySelector('progress,[role="progressbar"]')) ? -1 : nodes.length;
  `,
  );
}
export function resultState(scope: Scope, mediaSelector: string, refusalSelector?: string) {
  return expression(
    'resultState',
    { scope, mediaSelector, refusalSelector },
    `
    if (location.href !== p.scope.url) return {state:'moved'};
    const el=document.querySelectorAll(p.scope.selector)[p.scope.index];
    if (!el) return {state:'pending'};
    const results=Array.from(el.querySelectorAll(p.mediaSelector)).filter(n =>
      n.tagName !== 'IMG' || (n.complete !== false && n.naturalWidth !== 0)
    ).length;
    if (results) return {state:'ready',results};
    const refusal=p.refusalSelector && Array.from(document.querySelectorAll(p.refusalSelector)).find(n=>n.closest(p.scope.selector)===el);
    const refusalText=refusal?.textContent?.trim().slice(0,2000);
    return refusalText && !el.querySelector('[aria-busy="true"],[role="progressbar"]') ?
      {state:'blocked',refusalText} : {state:'pending'};
  `,
  );
}
export function meterRead(q: any, locale: string, panel?: MapTarget) {
  return expression(
    'meters',
    { q, patterns: variants(q.locate?.pattern, locale), resets: variants(q.reset?.pattern, locale), panel },
    `
    const group=(text,patterns) => {
      for (const s of patterns) {
        const parts=/^\\/(.*)\\/([imu]*)$/.exec(s);
        const m=parts && new RegExp(parts[1],parts[2]).exec(text);
        if (m) return m[1];
      }
    };
    if (p.q.unit === 'percent') return Object.entries(p.q.meters).map(([id,m]) => {
      const text=document.querySelector(m.locate)?.innerText || '';
      const n=group(text,[m.used]);
      return {id, used:n == null ? null : Number(n),resetText:text.replace(/\\d+\\s*%/,'').trim().slice(0,200)};
    });
    const amount=group(document.querySelector(p.q.locate.selector)?.innerText || '',p.patterns);
    return [{id:'credits',remaining:amount == null ? null : Number(amount.replace(/[.,]/g,'')),
      resetText:group(document.querySelector(p.panel)?.innerText || '',p.resets)?.slice(0,200)}];
  `,
  );
}

// Capture uses the held response index on every read, including after a job restart.
const mediaRoot = `
  if (location.href !== p.locator.url) throw Error('Result address changed');
  const root=document.querySelectorAll(p.responseSelector)[p.locator.responseIndex];
  if (!root) throw Error('Response missing');
  const media=root.querySelector(p.selector);
  if (!media) throw Error('Result missing');
`;
const encode = `
  const hex=b=>Array.from(new Uint8Array(b),v=>v.toString(16).padStart(2,'0')).join('');
  const hash=async b=>hex(await crypto.subtle.digest('SHA-256',b));
  const base64=b=>{ let s=''; for(let i=0;i<b.length;i+=16384) s+=String.fromCharCode(...b.subarray(i,i+16384)); return btoa(s); };
  const readBounded=async(response,cap)=>{
    if (!response.body || Number(response.headers.get('content-length'))>cap) throw Error('Body exceeds capture limit');
    const reader=response.body.getReader(), chunks=[];
    let size=0;
    try {
      while(true) {
        const {done,value}=await reader.read();
        if(done) break;
        size+=value.length;
        if(size>cap) { void reader.cancel(); throw Error('Body exceeds capture limit'); }
        chunks.push(value);
      }
    } finally {reader.releaseLock();}
    const bytes=new Uint8Array(size); let pos=0;
    for(const b of chunks){ bytes.set(b,pos);pos+=b.length; }
    return bytes;
  };
`;
export function readVideoChunk(p: object) {
  return expression(
    'videoChunk',
    p,
    mediaRoot + encode + `
    const url=new URL(media.currentSrc);
    if (p.srcHost && (url.protocol!=='https:' || url.hostname!==p.srcHost || url.port)) throw Error('Unexpected media host');
    let res;
    try {res=await fetch(url.href,{credentials:'include',redirect:'error',headers:{Range:'bytes='+p.start+'-'+(p.start+p.chunkSize-1)}});}
    catch {return {unavailable:true};}
    if (res.status===401 || res.status===403) throw Error('Media permission denied');
    // Past the end of a file whose size the server did not expose.
    if(res.status===416 && p.start>0) {void res.body?.cancel(); return {end:true};}
    if(res.status!==206) {void res.body?.cancel(); return {unavailable:true};}
    // Some hosts (Gemini's contribution.usercontent.google.com) answer 206 without exposing
    // Content-Range to CORS: read the chunk anyway and let a short chunk mark the end.
    const header=res.headers.get('content-range');
    const range=/^bytes (\\d+)-(\\d+)\\/(\\d+)$/.exec(header||'');
    const type=(res.headers.get('content-type')||'').split(';')[0].trim().toLowerCase();
    if((header && !range) || !p.contentTypes.includes(type)) throw Error('Invalid ranged media');
    let total=null,start=p.start,bytes;
    if(range) {
      const parsed=range.slice(1).map(Number); start=parsed[0]; total=parsed[2];
      const end=parsed[1];
      if(total>p.maxBytes || start!==p.start || end!==Math.min(total,start+p.chunkSize)-1 || end<start)
        throw Error('Invalid range or size');
      bytes=await readBounded(res,end-start+1);
    } else {
      bytes=await readBounded(res,p.chunkSize);
      if(bytes.length<1 || p.start+bytes.length>p.maxBytes) throw Error('Invalid range or size');
    }
    return {total,start,type,etag:res.headers.get('etag'),source:await hash(new TextEncoder().encode(url.href)),
      length:bytes.length,sha256:await hash(bytes),data:base64(bytes)};
  `,
  );
}
export function installCapture(p: object) {
  return expression(
    'installCapture',
    p,
    mediaRoot + encode + `
    const original=window.fetch, capture={status:'waiting', original};
    const pattern=new RegExp(p.urlPattern);
    const wrapper=async function(...args) {
      const res=await original.apply(this,args);
      const type=(res.headers.get('content-type')||'').split(';')[0].trim().toLowerCase();
      if(capture.status==='waiting' && location.href===p.locator.url && res.ok && pattern.test(res.url) && p.contentTypes.includes(type)) {
        capture.status='reading';
        if(window.fetch===wrapper)window.fetch=original;
        void (async()=>{
          const bytes=await readBounded(res.clone(),p.maxBytes);
          const sha256=await hash(bytes);
          Object.assign(capture,{status:'ready',bytes,type,sha256});
        })().catch(()=>{capture.status='failed';});
      }
      return res;
    };
    const disarm=()=>{if(window.fetch===wrapper)window.fetch=original;};
    // Also disarm if the server loses the session before its cleanup call.
    const timer=setTimeout(disarm,Math.max(1000,p.waitSeconds*1000));
    const expiry=setTimeout(()=>{disarm();delete window[p.key];},15*60*1000);
    Object.assign(capture,{wrapper,timer,expiry}); window[p.key]=capture; window.fetch=wrapper;
    return true;
  `,
  );
}
export function captureChunk(p: object) {
  return expression(
    'captureChunk',
    p,
    mediaRoot + encode + `
    const c=window[p.key];
    if(!c || c.status==='failed') throw Error('Image capture failed');
    if(c.status!=='ready') return {pending:true};
    const bytes=c.bytes.subarray(p.start,p.start+p.chunkSize);
    return {total:c.bytes.length,start:p.start,type:c.type,length:bytes.length,data:base64(bytes),sha256:await hash(bytes),fileHash:c.sha256};
  `,
  );
}
export function releaseCapture(key: string) {
  return expression(
    'releaseCapture',
    { key },
    `
    const c=window[p.key];
    if(c && window.fetch===c.wrapper) window.fetch=c.original;
    if(c) {clearTimeout(c.timer);clearTimeout(c.expiry);c.status='released'; delete window[p.key];}
    return true;
  `,
  );
}
export function thumbnail(p: object) {
  return expression(
    'thumbnail',
    p,
    mediaRoot + `
    const c=document.createElement('canvas');c.width=64;c.height=36;
    const ctx=c.getContext('2d');ctx.drawImage(media,0,0,64,36);
    const data=ctx.getImageData(0,0,64,36).data, grey=[];
    for(let i=0;i<data.length;i+=4)grey.push(Math.round(0.2126*data[i]+0.7152*data[i+1]+0.0722*data[i+2]));
    return grey;
  `,
  );
}
