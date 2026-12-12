// Loaded by the transcript only when a message may contain a form. Both hosts and
// journal replay enter through paintMessage. The server stamp identifies an offer,
// while the declared ID only identifies a form within the assistant's text.
import { splitUiBlocks, validateUiEnvelope } from './asst-ui-catalog.js';

export { splitUiBlocks };

export async function mountUiBlocks(blocks, container, stamps, hooks) {
  const claimed = new Set();
  let createUiForm;
  function showFallback(surface) {
    const fallback = document.createElement('p');
    fallback.className = 'asst-ui-fallback';
    fallback.textContent = surface.fallbackText || hooks.t('assistant.ui.fallback', 'Reply in the message box to continue.');
    container.appendChild(fallback);
  }
  for (const block of blocks) {
    if (block.error) continue;
    for (const envelope of block.envelopes || []) {
      const result = validateUiEnvelope(envelope);
      if (!result.ok) continue;
      const surface = result.surface;
      const record = stamps.find(item => !claimed.has(item) && item.declaredId === surface.surfaceId);
      if (!record) {
        showFallback(surface);
        continue;
      }
      claimed.add(record);
      if (!createUiForm) {
        try { ({ createUiForm } = await import('./asst-ui-render.js')); }
        catch { showFallback(surface); continue; }
      }
      if (!container.isConnected) return; // a final message or reload replaced this row
      let form;
      try { form = createUiForm(surface, record.surfaceId, hooks); }
      catch {
        hooks.onError?.(record, { code: 'VALIDATION_FAILED', path: '/createSurface/components', message: 'Could not render form components.' });
        showFallback(surface);
        continue;
      }
      record.form = form;
      container.appendChild(form.el);
      form.setAvailable(hooks.available());
      if (record.action && !form.answer(record.action)) record.action = null;
      if (record.stale) form.stale();
      if (surface.presentation === 'ask') hooks.registerAsk(form);
    }
  }
}
