/** Why Codex's listing says a plugin cannot be installed (lib/skills/discover-codex.js CODEX_UNAVAILABLE). */
export const CODEX_UNAVAILABLE = ['install_not_available', 'disabled_by_admin', 'plan_not_eligible', 'required_app_unavailable'];

/** Why a plugin of the Antigravity marketplaces cannot be installed from here (lib/skills/discover-antigravity.js ANTIGRAVITY_UNAVAILABLE). */
export const ANTIGRAVITY_UNAVAILABLE = ['archive_host', 'not_pinned'];

// Server failures are translated by code. Unknown codes remain useful diagnostics without leaking server prose.
export function studioErrorText(t, error) {
  const code = error?.code || error?.body?.code;
  const keys = {
    WORKER_BROWSER: 'workerBrowser', GUEST_FORBIDDEN: 'owner', UI_ONLY: 'owner', OWNER_REQUIRED: 'owner',
    WORKERS_NOT_PERMITTED: 'owner', ASSISTANT_CREDENTIAL_REQUIRED: 'owner',
    PAGE_SECRET_REQUIRED: 'pageSession', UI_HEADER_REQUIRED: 'pageSession',
    revision_conflict: 'conflict', draft_conflict: 'conflict', etag_conflict: 'conflict',
    revision_not_found: 'missing', artifact_not_found: 'missing', not_found: 'missing',
    scan_incomplete: 'scanIncomplete', scan_blocked: 'scanBlocked', export_blocked: 'exportBlocked',
    catalog_incomplete: 'catalogIncomplete', source_changed: 'sourceChanged', unsafe_source: 'unsafeSource',
    export_review_required: 'exportReviewRequired', invalid_name: 'invalidName', invalid_format: 'invalidFormat',
    invalid_profile: 'invalidProfile', export_transform_failed: 'exportTransformFailed',
    blob_missing: 'revisionDamaged', blob_corrupt: 'revisionDamaged', revision_corrupt: 'revisionDamaged',
    export_incompatible: 'exportIncompatible', invalid_frontmatter: 'invalidFrontmatter',
    invalid_source: 'invalidSource', invalid_id: 'missing', art_not_found: 'missing', invalid_target: 'invalidTarget',
    invalid_confirmation: 'confirmChanged', plan_changed: 'installPlanChanged', review_state: 'reviewState', license_conflict: 'licenseConflict',
    source_disabled: 'sourceDisabled', source_unavailable: 'sourceUnavailable',
    // Discover as a store (lib/skills/discover.js)
    source_rate_limited: 'sourceRateLimited', source_limit: 'sourceLimit', invalid_catalog: 'invalidCatalog', item_not_found: 'missing',
    prepare_required: 'prepareRequired', confirm_changed: 'confirmChanged', not_a_skill: 'notASkill',
    plugin_runtime_unavailable: 'pluginRuntimeUnavailable', plugin_install_failed: 'pluginInstallFailed', plugin_not_listed: 'pluginNotListed',
    // The Codex plugin catalog (lib/skills/discover-codex.js): what a conversation with Codex's app-server came to.
    codex_not_installed: 'codexNotInstalled', codex_not_signed_in: 'codexNotSignedIn', codex_method_unknown: 'codexMethodUnknown',
    codex_timeout: 'codexTimeout', codex_malformed: 'codexMalformed', codex_too_large: 'codexMalformed',
    codex_exited: 'codexUnavailable', codex_rpc_error: 'codexUnavailable',
    // The Antigravity plugin marketplaces (lib/skills/discover-antigravity.js): an archive that is not the one its
    // marketplace pins, and one that is not the plugin that was listed.
    archive_hash_mismatch: 'archiveHashMismatch', plugin_manifest_invalid: 'pluginManifestInvalid', invalid_source_pin: 'pluginManifestInvalid',
  };
  const body = error?.body || error;
  if (code === 'plugin_action_failed') return t(`skillsStudio.errors.agyAction.${['timeout', 'list', 'unchanged'].includes(body.cause) ? body.cause : 'exit'}`);
  if (code === 'plugin_not_installed') return t('skillsStudio.errors.agyNotInstalled');
  if (code === 'export_blocked' && body?.reason === 'lint') return t('skillsStudio.errors.exportLint', { detail: (body.diagnostics || []).slice(0, 5).map((d) => [d.file, d.line, d.message].filter(Boolean).join(': ')).join('; ') });
  // A plugin Codex installs: the same codes as a Claude Code plugin, said of Codex and of why.
  if (body?.runtime?.id === 'codex' || body?.runtime === 'codex') {
    if (code === 'plugin_runtime_unavailable') return t(`skillsStudio.errors.${({ signed_out: 'codexNotSignedIn', method_unknown: 'codexMethodUnknown' })[body.runtime.reason] || 'codexNotInstalled'}`);
    if (code === 'plugin_install_failed') return t('skillsStudio.errors.codexInstallFailed');
  }
  // A plugin agy installs: the same codes again, said of Antigravity's command line and of what became of the install.
  if (body?.runtime?.id === 'antigravity' || body?.runtime === 'antigravity') {
    if (code === 'plugin_runtime_unavailable') return t('skillsStudio.errors.antigravityNotInstalled');
    if (code === 'plugin_install_failed') return t(`skillsStudio.errors.antigravityInstall.${['timeout', 'not_listed'].includes(body.cause) ? body.cause : 'exit'}`);
  }
  if (code === 'plugin_unavailable') return t(`skillsStudio.errors.pluginUnavailable.${[...CODEX_UNAVAILABLE, ...ANTIGRAVITY_UNAVAILABLE].includes(body?.reason) ? body.reason : 'install_not_available'}`);
  if (keys[code]) return t(`skillsStudio.errors.${keys[code]}`);
  return t('skillsStudio.errors.request', { code: typeof code === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(code) ? code : 'network' });
}
