import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { findProvider, discoverProvider } from "../runner/discovery.mjs";
import { discussionQuota } from "../runner/chat-policy.mjs";
import { createCompletionRegistry } from "../runner/completion-registry.mjs";
import { computerLoop } from "../runner/computer-loop.mjs";
import {
  accessQuestion,
  accessReply,
  sourceOf,
} from "../runner/access-status.mjs";
import { createNativeSessions } from "./native-sessions.mjs";
import { launchIntent } from "../runner/launch-intent.mjs";
import { discussionContext } from "../runner/providers/chat-context.mjs";

export function createDesktopChat({
  dataDir,
  installationId,
  origin,
  request,
  confirm,
  discover = discoverProvider,
  find = findProvider,
  transport,
  onRead = () => {},
  registry = createCompletionRegistry(),
  computer,
  communicate,
}) {
  const pending = new Set();
  const sessions = createNativeSessions({
    dataDir,
    installationId,
    origin,
    request,
    confirm,
    find,
  });
  return async (job) => {
    if (pending.has(job?.provider) || pending.size >= 3)
      throw Error("CHAT_BUSY");
    if (
      !job ||
      !registry.has(job.provider) ||
      typeof job.model !== "string" ||
      job.model.length > 200 ||
      typeof job.name !== "string" ||
      job.name.length > 100 ||
      !Array.isArray(job.context) ||
      job.context.length > 30 ||
      JSON.stringify(job.context).length > 60000
    )
      throw Error("CHAT_ASSIGNMENT_INVALID");
    pending.add(job.provider);
    let cwd, nativeSession;
    try {
      // A grant lookup uses the current project binding, never a CLI's self-report.
      const question = accessQuestion(job);
      if (question) {
        if (!job.computerAccess) return accessReply(question, null);
        if (computer?.checkAccess)
          return await computer.checkAccess(job, question);
      }
      const command = await find(job.provider);
      if (!command)
        return { ok: false, body: "", read: false, reason: "cli_missing" };
      const snapshot = await discover(job.provider, { command });
      // Paid API credentials and unknown accounts are never substituted for a member subscription.
      const quotaReason = discussionQuota(snapshot, job.provider, job.model);
      if (
        (job.provider === "codex"
          ? snapshot.status !== "authenticated_subscription"
          : snapshot.status !== "connected") ||
        !snapshot.models?.some((m) => m.id === job.model) ||
        quotaReason
      )
        return {
          ok: false,
          body: "",
          read: false,
          reason: !["authenticated_subscription", "connected"].includes(
            snapshot.status,
          )
            ? "login_required"
            : !snapshot.models?.some((m) => m.id === job.model)
              ? "model_unavailable"
              : quotaReason,
        };
      const base = join(dataDir, "chat-sessions");
      await mkdir(base, { recursive: true });
      if (
        job.session?.canResume &&
        request &&
        ["codex", "antigravity", "qoder"].includes(job.provider)
      ) {
        try {
          nativeSession = await sessions.open(job, command);
          job = { ...job, session: nativeSession.session };
          if (nativeSession.external) {
            // Do not add unrelated historical chat messages to a user-selected
            // local conversation. The provider already retains prior turns.
            job.context = [sourceOf(job)];
          }
        } catch (error) {
          return {
            ok: false,
            body: "",
            read: false,
            reason:
              error.message === "SESSION_BUSY"
                ? "session_busy"
                : "session_unavailable",
          };
        }
      } else if (job.session?.nativeThread) {
        return {
          ok: false,
          body: "",
          read: false,
          reason: "session_unavailable",
        };
      }
      // A standalone launch advertises only one tool. Do not let that limited
      // toolset become the permanent schema of a managed Codex conversation.
      const standalone =
        job.provider === "codex" &&
        nativeSession &&
        !nativeSession.external &&
        !!launchIntent(sourceOf(job), job);
      if (!nativeSession || standalone)
        cwd = await mkdtemp(join(base, "turn-"));
      const completion = (extra = {}) => {
        const context = extra.context || discussionContext(job, sourceOf(job));
        if (!context)
          return { ok: false, read: false, body: "", reason: "context_limit" };
        return (
          transport || ((options) => registry.complete(job.provider, options))
        )({
          command,
          cwd: cwd || nativeSession.cwd,
          model: job.model,
          modelName: snapshot.models.find((m) => m.id === job.model)?.name,
          name: job.name,
          sourceMessageId: job.sourceMessageId,
          context,
          onRead: () => onRead({ id: job.id, leaseId: job.leaseId }),
          ...extra,
          ...(nativeSession && !standalone ? { nativeSession } : {}),
        });
      };
      const report = (outcome) =>
        job.session
          ? {
              ...outcome,
              sessionStatus:
                outcome.ok && nativeSession && !standalone
                  ? nativeSession.status
                  : { native: false },
            }
          : outcome;
      if (job.computerAccess) {
        if (!computer)
          return {
            ok: false,
            read: false,
            body: "",
            reason: "desktop_update_required",
          };
        // The installed protocol only accepts dynamicTools on thread/start.
        // Existing third-party threads use the same scoped JSON broker as the
        // other adapters, never a provider shell or an ungranted native tool.
        return report(
          await computer.execute(job, completion, communicate, {
            nativeTools:
              job.provider === "codex" &&
              !transport &&
              !nativeSession?.external,
          }),
        );
      }
      if (communicate)
        return report(
          await computerLoop({
            job,
            complete: completion,
            authorize: async () => {},
            operate: async () => {
              throw Error("OPERATION_NOT_GRANTED");
            },
            communicate: (action) => communicate(job, action),
            maxSteps: 4,
          }),
        );
      return report(await completion());
    } finally {
      nativeSession?.close();
      pending.delete(job.provider);
      if (cwd)
        await rm(cwd, {
          recursive: true,
          force: true,
          maxRetries: 3,
          retryDelay: 100,
        }).catch(() => {});
    }
  };
}
