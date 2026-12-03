// Protection is per immutable library identity. Distinct records with the same name must remain separately selectable.
export function protectionEntries(skills) {
  return [...new Map(skills.map((s) => [s.skillId, s])).values()].map((s) => ({ ...s,
    sourceCode: ['bundled', 'adopted', 'import', 'local', 'assistant', 'github'].includes(s.origin?.kind) ? s.origin.kind : 'local',
    detail: [s.origin?.path, s.skillId].filter(Boolean).join(' · '),
  }));
}

/** What the search field of the Discover screen looks through: an item's names, description, publisher, tags and place. */
export function discoverSearchText(i) {
  return [i?.displayName, i?.name, i?.description, i?.publisher?.name, i?.category, ...(Array.isArray(i?.tags) ? i.tags : []), i?.repo, i?.subpath].filter((v) => typeof v === 'string' && v).join(' ').toLowerCase();
}

/** An item's license in words: what it declares itself, else its source's terms (translated by their code). */
export function discoverLicenseText(t, license) {
  if (typeof license === 'string') return license;
  if (license?.declared === false && license.code) return t(`licenses.${license.code}`);
  return typeof license?.text === 'string' ? license.text : '';
}

export function scannerState(scanner) {
  return !scanner.enabled ? 'disabled' : scanner.available && scanner.status === 'ready' ? 'ready' : 'unavailable';
}
