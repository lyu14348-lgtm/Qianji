export function createProviderDiscoveryCache({
  discover,
  clock = Date.now,
  ttlMs = 30000,
}) {
  const values = new Map(),
    pending = new Map();
  return async (provider, options) => {
    const cached = values.get(provider);
    if (cached && clock() - cached.at < ttlMs) return cached.value;
    if (pending.has(provider)) return pending.get(provider);
    const request = Promise.resolve()
      .then(() => discover(provider, options))
      .then((value) => {
        values.set(provider, { at: clock(), value });
        return value;
      })
      .finally(() => pending.delete(provider));
    pending.set(provider, request);
    return request;
  };
}
