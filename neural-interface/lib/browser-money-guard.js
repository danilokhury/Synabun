// The owner setting lives outside the replaceable browser config. A stale Settings
// form, an inventory, a new pairing or a session lift can never persist a change.
export function createMoneyGuard({ store, sessions, route, log = console.warn }) {
  let enabled = store.read()?.moneyGuard !== false;
  const active = session => enabled && !session?.allowPaidAdsSurfaces;
  // Keep changes in order across Settings and the popup. Prepare every live
  // context before committing. A failed save restores the previous routes.
  const opening = new Set();
  let tail = Promise.resolve();
  function serial(work) {
    const done = tail.then(work);
    tail = done.catch(() => {});
    return done;
  }
  async function apply(session, next) {
    if (session.context) await route(session.context, () => active(session), next);
  }
  async function change(targets, next, commit) {
    const settled = await Promise.allSettled(targets.map(s => apply(s, next)));
    try {
      const failure = settled.find(r => r.status === 'rejected');
      if (failure) throw failure.reason;
      commit();
    } catch (error) {
      const restored = await Promise.allSettled(targets.map(s => apply(s, active(s))));
      if (restored.some(r => r.status === 'rejected')) log('[money-guard] Could not restore all network rules');
      throw error;
    }
  }
  return {
    active,
    read: () => enabled,
    set(value, source, authorized = () => true) {
      return serial(async () => {
        if (typeof value !== 'boolean' || !['Settings', 'extension'].includes(source)) throw new TypeError('Invalid money guard change');
        if (!authorized()) throw new Error('Connection ended');
        if (enabled === value) return enabled;
        const live = [...new Set([...sessions.values(), ...opening])].filter(s => s.context && !s.allowPaidAdsSurfaces);
        await change(live, value, () => {
          if (!authorized()) throw new Error('Connection ended');
          store.write({ moneyGuard: value });
          enabled = value;
          log(`[money-guard] source=${source} moneyGuard=${value}`);
        });
        return enabled;
      });
    },
    lift(session, allow) {
      return serial(() => change([session], enabled && !allow, () => { session.allowPaidAdsSurfaces = allow; }));
    },
    // A context can spend seconds navigating before it enters the session
    // registry. Include it in writes until registration or launch failure.
    attach(session) {
      return serial(async () => {
        await apply(session, active(session));
        opening.add(session);
        return () => opening.delete(session);
      });
    },
  };
}
