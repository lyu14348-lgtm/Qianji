import { codexChat } from "./providers/codex-chat.mjs";
import { antigravityChat } from "./providers/antigravity-chat.mjs";
import { qoderChat } from "./providers/qoder-chat.mjs";
/** Adapters supply text; the shared broker owns every filesystem/command permission. */
export function createCompletionRegistry(extra = {}) {
  const entries = new Map(
    Object.entries({
      codex: codexChat,
      antigravity: antigravityChat,
      qoder: qoderChat,
      ...extra,
    }),
  );
  for (const [id, complete] of entries)
    if (
      !/^[a-z0-9][a-z0-9_-]{0,60}$/.test(id) ||
      typeof complete !== "function"
    )
      throw Error("ADAPTER_INVALID");
  return {
    ids: () => [...entries.keys()],
    has: (id) => entries.has(id),
    complete: (id, options) => {
      if (!entries.has(id)) throw Error("ADAPTER_UNAVAILABLE");
      return entries.get(id)(options);
    },
  };
}
