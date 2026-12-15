export function normalizeAntigravityQuota(value) {
  const groups = value?.command?.data?.groups || value?.groups;
  if (!Array.isArray(groups)) throw Error("UNSUPPORTED_USAGE_SCHEMA");
  return groups
    .flatMap((group) => (Array.isArray(group?.buckets) ? group.buckets : []))
    .slice(0, 100)
    .filter((b) => b && typeof b.id === "string")
    .map((b) => ({
      id: b.id.slice(0, 200),
      name:
        typeof b.name === "string" ? b.name.slice(0, 200) : b.id.slice(0, 200),
      primary: {
        remainingPercent:
          typeof b.remaining_fraction === "number" &&
          Number.isFinite(b.remaining_fraction) &&
          b.remaining_fraction >= 0 &&
          b.remaining_fraction <= 1
            ? Math.round(b.remaining_fraction * 10000) / 100
            : null,
        resetsAt:
          typeof b.reset_time === "string" &&
          Number.isFinite(Date.parse(b.reset_time))
            ? new Date(b.reset_time).toISOString()
            : null,
        windowMinutes: null,
      },
      secondary: null,
    }));
}
