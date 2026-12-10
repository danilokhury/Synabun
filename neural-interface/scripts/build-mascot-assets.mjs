#!/usr/bin/env node
// Optimise registered v3 drawings without resizing, redrawing or changing timing.
import { readFile, writeFile, readdir, rm, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import sharp from 'sharp';

const here = path.dirname(fileURLToPath(import.meta.url));
const design = path.resolve(here, '../../.synabun/design');
const out = path.resolve(here, '../public/assets/mascot');
// A worktree may have just the new source sheets and the shipped v3 assets.
const shoppingOnly = process.argv.includes('--shopping-only');
const collections = shoppingOnly ? ['mascot-shopping'] : ['mascot-animations-v3', 'mascot-shopping'];

async function buildSet(subdir = '') {
  const dir = path.join(out, subdir);
  const manifestPath = path.join(dir, 'manifest.json');
  const manifest = shoppingOnly ? JSON.parse(await readFile(manifestPath, 'utf8')) : {};
  const files = new Map();
  for (const collection of collections) {
    const src = path.join(design, collection, subdir);
    const source = JSON.parse(await readFile(path.join(src, 'manifest.json'), 'utf8'));
    for (const state of source.states) {
      const key = !subdir && state.id === 'thinking' ? 'think' : state.id;
      const input = await readFile(path.join(src, state.gif));
      const meta = await sharp(input, { animated: true }).metadata();
      const once = !state.intended_behavior.includes('loop');
      const gif = await sharp(input, { animated: true }).gif({ loop: once ? 1 : 0, delay: meta.delay, colours: 16, dither: 0, effort: 10 }).toBuffer();
      const png = await sharp(path.join(src, state.still)).png({ compressionLevel: 9 }).toBuffer();
      files.set(`${key}.gif`, gif);
      files.set(`${key}.png`, png);
      manifest[key] = { source: state.gif, duration: meta.delay.reduce((a, b) => a + b, 0), once, width: meta.width, height: meta.pageHeight || meta.height, frames: meta.pages, bytes: gif.length };
      if (collection === 'mascot-shopping') manifest[key].sourceCollection = collection;
    }
  }

  // Read and encode every source before replacing or pruning shipped files.
  await mkdir(dir, { recursive: true });
  for (const [name, bytes] of files) await writeFile(path.join(dir, name), bytes);
  if (!shoppingOnly) {
    for (const name of await readdir(dir)) {
      if (/\.(gif|png)$/.test(name) && !files.has(name)) await rm(path.join(dir, name));
    }
  }
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
  console.log(`${dir}: ${Object.keys(manifest).length} assets`);
}
await buildSet();
await buildSet('scenes');
