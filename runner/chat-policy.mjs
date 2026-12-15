export function discussionModel(models = [], preference, provider) {
  if (preference?.mode === "fixed")
    return models.find((m) => m.id === preference.model)?.id || null;
  if (provider === "qoder" && models.some((m) => m.id === "efficient"))
    return "efficient";
  // "gemini" contains "mini": match model-name segments, never substrings.
  return (
    (
      models.find((m) =>
        /(?:^|[-_ ])(?:mini|flash|luna)(?:[-_ ]|$)/i.test(m.id),
      ) ||
      models.find((m) => /-low$/i.test(m.id)) ||
      models.find((m) => m.isDefault) ||
      models[0]
    )?.id || null
  );
}
export function discussionQuota(snapshot, provider, model) {
  const pools = (snapshot.quota || []).filter(
    (q) =>
      provider !== "antigravity" ||
      q.id?.startsWith(/^claude[-_]/i.test(model) ? "3p-" : "gemini-"),
  );
  if (!pools.length)
    return provider === "qoder" && snapshot.membershipAuthVerified === true
      ? null
      : "quota_unknown";
  const windows = pools
    .flatMap((q) => [q.primary, q.secondary])
    .filter(Boolean);
  if (windows.some((w) => w.remainingPercent === 0)) return "quota_exhausted";
  if (
    !windows.some(
      (w) => typeof w.remainingPercent === "number" && w.remainingPercent > 0,
    )
  )
    return "quota_unknown";
  return null;
}
