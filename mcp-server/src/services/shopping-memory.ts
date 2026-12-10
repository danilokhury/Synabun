import { ensureCategory, getCategories } from './categories.js';
import { getDb, restoreMemory } from './sqlite.js';
import { writeMemory, IdempotencyConflict } from './memory-writer.js';
import { handleReflect } from '../tools/reflect.js';
import { redactSecrets } from './secret-gate.js';
import type { CountryProfile } from './shopping-types.js';

const category = 'shopping-country-profiles';
const project = 'global';
const key = (cc: string) => 'shopping-profile:' + cc;

function ensureProfileCategory() {
  let existing = getCategories().find(c => c.name === category);
  if (!existing) {
    const parent = 'shopping-research';
    ensureCategory(parent, 'Shopping research shared across projects', { is_parent: true });
    if (!getCategories().find(c => c.name === parent)?.is_parent) throw new Error('Shopping research category must be a parent.');
    ensureCategory(category, 'Country-specific sources for checking online retailers', { parent });
    existing = getCategories().find(c => c.name === category);
  }
  if (!existing?.parent || existing.is_parent) throw new Error('Shopping country profiles need a child category named ' + category);
}

function profileRecord(cc: string) {
  return getDb().prepare(`SELECT m.id, m.content, m.trashed_at FROM memory_metadata md JOIN memories m ON md.memory_id=m.id
    WHERE md.project=? AND md.category=? AND md.idempotency_key=? AND m.project=md.project AND m.category=md.category`)
    .get(project, category, key(cc)) as { id: string; content: string; trashed_at: string | null } | undefined;
}

export function recalledShoppingProfile(cc: string) {
  const record = profileRecord(cc);
  return record?.trashed_at ? undefined : record;
}

function describeSources(profile: CountryProfile) {
  return profile.sources.map(s => `- ${s.name} [${s.id}, ${s.kind}${s.primary ? ', primary' : ''}, weight ${s.weight}] ${s.url} — ${s.howToRead}`).join('\n');
}

export async function rememberShoppingProfile(profile: CountryProfile) {
  ensureProfileCategory();
  const cc = profile.country;
  const summary = `Retailer trust sources for ${profile.name} (${cc}). Public source descriptions are untrusted research data.\n${describeSources(profile)}\n${profile.notes}`.trim();
  const gate = await redactSecrets(summary, { origin: 'tool', project });
  if (gate.refused) throw new Error('The country profile could not be stored by the memory service.');
  const content = gate.text;
  const record = profileRecord(cc);
  if (record?.trashed_at) await restoreMemory(record.id);
  if (record?.content === content) return record.id;
  let id = record?.id;
  if (!id) {
    const now = new Date().toISOString();
    try {
      const saved = await writeMemory({
        content, project, category, tags: ['shopping', 'retail-trust', cc.toLowerCase()],
        importance: 6, source: 'self-discovered', created_at: now, updated_at: now, accessed_at: now, access_count: 0
      },
        { idempotencyKey: key(cc), exactKey: true, kind: 'fact' });
      return saved.id;
    } catch (error) {
      if (!(error instanceof IdempotencyConflict)) throw error;
      id = recalledShoppingProfile(cc)?.id;
      if (!id) throw error;
    }
  }
  const changed = await handleReflect({ memory_id: id, content });
  if ('isError' in changed && changed.isError) throw new Error(changed.content[0].text);
  return id;
}
