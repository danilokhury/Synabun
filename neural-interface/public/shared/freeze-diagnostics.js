const url = '/api/system/app/freeze-diagnostics';

export async function freezeDiagnostics(fetchImpl, payload) {
  const options = { cache: 'no-store', headers: { Accept: 'application/json' } };
  if (payload) {
    options.method = 'PUT';
    options.headers['Content-Type'] = 'application/json';
    options.headers['X-SynaBun-UI'] = '1';
    options.body = JSON.stringify(payload);
  }
  const response = await fetchImpl(url, options);
  if (!response.ok) throw new Error('Freeze diagnostics unavailable');
  return response.json();
}

export function diagnosticsRow(state) {
  return {
    checked: state?.forcedByEnv ? state.effective : state?.enabled,
    disabled: !state || !!state.forcedByEnv,
    note: state?.forcedByEnv ? 'settings.redesign.app.freezeForced'
      : state?.needsRestart ? 'settings.redesign.app.window.restartNeeded' : '',
  };
}

export function createFreezePrompt({ request, show, hide, failed }) {
  let generation = 0;
  let pending = false;
  let saving = false;
  function display(state) {
    pending = state?.promptPending === true && !state.forcedByEnv;
    if (pending) show();
    else hide();
  }
  return {
    async refresh(guest = false) {
      const revision = ++generation;
      if (guest) return display(null);
      let state;
      try { state = await request(); } catch {}
      if (revision === generation) display(state);
    },
    async answer(answer) {
      if (!pending || saving) return;
      saving = true;
      ++generation;
      try { await request({ answer }); ++generation; display(null); }
      catch { if (pending) failed(); }
      finally { saving = false; }
    },
  };
}
