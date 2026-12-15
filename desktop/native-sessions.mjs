import { createHash, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import {
  mkdir,
  mkdtemp,
  rm,
  readFile,
  realpath,
  lstat,
} from "node:fs/promises";
import { join } from "node:path";
import { findProvider } from "../runner/discovery.mjs";
import { codexSessionList } from "../runner/providers/codex-chat.mjs";
import {
  acpSessionAccount,
  acpSessionList,
} from "../runner/providers/acp-sessions.mjs";

const hash = (...parts) =>
  createHash("sha256").update(JSON.stringify(parts)).digest("hex");
const keyOk = (s) => typeof s === "string" && /^[a-f0-9]{64}$/.test(s);
const field = (s) => typeof s === "string" && /^[\w-]{1,140}$/.test(s);
const fail = () => {
  throw Error("SESSION_UNAVAILABLE");
};
const held = new Set();
const providers = {
  codex: "Codex",
  antigravity: "Antigravity",
  qoder: "Qoder",
};
const clean = (value) =>
  String(value || "")
    .replace(/[\p{C}\p{Z}]+/gu, " ")
    .trim()
    .slice(0, 80);
// Retain 0.21.15 private Codex links, but never accept a private receipt as
// consent to post to any group. Provider and group are verified server-side.
const tokenFor = (token, { nativeKey, group, provider }) =>
  group ? hash(token, nativeKey, "group", provider) : hash(token, nativeKey);

// Only the desktop process stores provider thread ids. The application server
// holds a scoped random reference, never an RPC argument or a file name.
export function createNativeSessions({
  dataDir,
  installationId,
  origin,
  request,
  confirm,
  find = findProvider,
}) {
  const folder = join(dataDir, "chat-sessions");
  const scope = origin && installationId ? hash(origin, installationId) : null;
  function store(fn) {
    if (!scope) fail();
    const db = new DatabaseSync(join(folder, "bindings.sqlite"));
    try {
      db.exec(
        "PRAGMA busy_timeout=3000; CREATE TABLE IF NOT EXISTS native_binding(slot TEXT PRIMARY KEY, device TEXT NOT NULL, token TEXT, scope TEXT, account TEXT, thread TEXT NOT NULL, provider TEXT NOT NULL, compact INTEGER NOT NULL, UNIQUE(provider,thread))",
      );
      return fn(db);
    } finally {
      db.close();
    }
  }
  const lookup = (slot) =>
    store((db) =>
      db.prepare("SELECT * FROM native_binding WHERE slot=?").get(slot),
    );
  const slotFor = ({ id, agentId, channelId }) => {
    if (!field(id) || !field(agentId) || !field(channelId)) fail();
    return hash(scope, id, agentId, channelId);
  };
  // A renderer cannot downgrade a group request to a private confirmation or
  // feed this process a path, provider or arbitrary thread id of its choice.
  const requests = new Map();
  async function target(input, detached = false) {
    const slot = slotFor(input);
    const { id, channelId, workspaceId, agentId, provider, group, nativeKey } =
      input;
    if (
      !scope ||
      !field(workspaceId) ||
      !Object.hasOwn(providers, provider) ||
      typeof group !== "boolean" ||
      !keyOk(nativeKey)
    )
      fail();
    const actual = await request("/computer/work-session", "POST", {
      id,
      channelId,
      workspaceId,
      agentId,
      installationId,
    });
    if (
      actual.group !== group ||
      actual.provider !== provider ||
      (!detached && actual.nativeKey !== nativeKey) ||
      !field(actual.ownerId) ||
      !field(actual.localId)
    )
      fail();
    return { ...actual, slot };
  }
  async function projectPath({ ownerId, localId }) {
    const config = JSON.parse(
      await readFile(join(dataDir, "computer-directories.json"), "utf8"),
    );
    const local = config.items.find(
      (i) =>
        i.origin === origin && i.ownerId === ownerId && i.localId === localId,
    );
    if (!local || (await realpath(local.path)) !== local.path) fail();
    const stat = await lstat(local.path, { bigint: true });
    if (
      !stat.isDirectory() ||
      String(stat.dev) !== local.identity.dev ||
      String(stat.ino) !== local.identity.ino
    )
      fail();
    return local.path;
  }
  async function catalog(info, threadId) {
    const { provider } = info;
    const command = await find(provider);
    if (!command) fail();
    await mkdir(folder, { recursive: true });
    const cwd = await mkdtemp(join(folder, "catalog-"));
    try {
      return provider === "codex"
        ? await codexSessionList({ command, cwd, threadId })
        : await acpSessionList({
            command,
            provider,
            cwd,
            threadId,
            project: await projectPath(info),
          });
    } finally {
      await rm(cwd, {
        recursive: true,
        force: true,
        maxRetries: 3,
        retryDelay: 100,
      }).catch(() => {});
    }
  }
  const describe = (info) =>
    [
      info.group ? "群聊「" + clean(info.channelName) + "」" : "本人私信",
      clean(info.agentName),
      clean(info.workspaceName),
    ].join(" · ");
  async function list(input) {
    const info = await target(input);
    requests.delete(info.slot);
    if (
      !confirm ||
      (await confirm({
        title: "查看本机 " + providers[info.provider] + " 对话",
        detail:
          describe(info) +
          "\n仅在本机显示可选对话的标题与时间。部分标题可能来自首条消息。不会导入聊天记录。",
      })) !== true
    )
      return [];
    const { account, items } = await catalog(info);
    await target(input);
    const used = store(
      (db) =>
        new Set(
          db
            .prepare(
              "SELECT thread FROM native_binding WHERE provider=? AND slot<>?",
            )
            .all(info.provider, info.slot)
            .map((r) => r.thread),
        ),
    );
    const rows = items.filter((row) => !used.has(row.id));
    if (requests.size >= 20) requests.delete(requests.keys().next().value);
    requests.set(info.slot, {
      key: info.nativeKey,
      account,
      expires: Date.now() + 300000,
      rows: new Map(rows.map((row) => [row.id, row])),
    });
    return rows;
  }
  async function bind(input) {
    const info = await target(input);
    const { slot, provider, group } = info;
    const selected = requests.get(slot);
    if (
      !field(input.threadId) ||
      !confirm ||
      !selected ||
      selected.expires < Date.now() ||
      selected.key !== info.nativeKey ||
      !selected.rows.has(input.threadId) ||
      held.has(slot)
    )
      fail();
    const { account, items } = await catalog(info, input.threadId);
    const item = items.find((x) => x.id === input.threadId);
    const shown = selected.rows.get(input.threadId);
    if (
      !item ||
      item.title !== shown.title ||
      item.updatedAt !== shown.updatedAt ||
      account !== selected.account ||
      (provider === "codex" && !account)
    )
      fail();
    const allowed = await confirm({
      title: group
        ? "将此 " + providers[provider] + " 对话专用于该群？"
        : "关联本机 " + providers[provider] + " 对话",
      group,
      detail: [
        describe(info),
        "「" + clean(item.title) + "」",
        [
          item.updatedAt ? new Date(item.updatedAt).toLocaleString() : "",
          "尾号 " + item.id.slice(-8),
        ]
          .filter(Boolean)
          .join(" · "),
        group
          ? "群内所有人均可看到回复，其中可能包含这段对话原有的内容。请仅选择可与全群分享的专用对话，切勿选择个人私信或含敏感信息的对话。仅你本人发起的任务会续接。"
          : "仅在本人私信中续接。原有内容可能影响回复。",
        "新消息与任务结果将进入原对话，请勿同时在其他窗口发送。电脑权限仍按千机授权执行。",
        ...(!account
          ? ["此版本无法核对登录账号。每次从千机续接前需在本机确认。"]
          : []),
      ].join("\n"),
    });
    if (allowed !== true || held.has(slot)) fail();
    // Re-check after the native confirmation dialog. The user may have
    // continued the local thread, switched accounts, or left the dialog open.
    const verified = await catalog(info, input.threadId);
    if (
      verified.account !== account ||
      !verified.items.some(
        (x) =>
          x.id === item.id &&
          x.title === item.title &&
          x.updatedAt === item.updatedAt,
      )
    )
      fail();
    const fresh = await target(input);
    if (
      held.has(slot) ||
      selected.expires < Date.now() ||
      requests.get(slot) !== selected ||
      describe(fresh) !== describe(info)
    )
      fail();
    requests.delete(slot);
    const nativeThread = randomUUID();
    const result = store((db) =>
      db
        .prepare(
          "INSERT INTO native_binding VALUES(?,?,?,?,?,?,?,0) ON CONFLICT(slot) DO UPDATE SET token=excluded.token,provider=excluded.provider,account=excluded.account,thread=excluded.thread,scope=NULL,compact=0 WHERE token IS NOT NULL",
        )
        .run(
          slot,
          scope,
          tokenFor(nativeThread, info),
          null,
          account,
          item.id,
          provider,
        ),
    );
    if (!result.changes) fail();
    return { nativeThread };
  }
  async function unlink(input) {
    // The UI first removes the server link; in a failed bind, the server
    // never committed it. Never detach a still-authorized or unrelated row.
    const { slot } = await target(input, true);
    if (held.has(slot)) throw Error("SESSION_BUSY");
    await mkdir(folder, { recursive: true });
    const current = lookup(slot);
    if (
      input.nativeThread &&
      current?.token !== tokenFor(input.nativeThread, input)
    )
      fail();
    requests.delete(slot);
    store((db) =>
      db
        .prepare(
          "DELETE FROM native_binding WHERE slot=? AND token IS NOT NULL",
        )
        .run(slot),
    );
    return { ok: true };
  }
  async function open(job, command) {
    if (
      !scope ||
      typeof request !== "function" ||
      !field(job.id) ||
      !field(job.leaseId)
    )
      fail();
    // The renderer cannot select a thread by including an arbitrary id in a job.
    const fresh = await request(
      "/computer/runs/" + job.id + "/session",
      "POST",
      { leaseId: job.leaseId, installationId },
    );
    const source = job.context.find((m) => m.id === fresh.sourceMessageId);
    const session = fresh.session;
    if (
      !source ||
      source.channel_id !== fresh.channelId ||
      source.body !== fresh.sourceBody ||
      source.sender_id !== fresh.requesterId ||
      !session ||
      session.id !== job.session?.id ||
      session.nativeKey !== job.session?.nativeKey ||
      session.nativeThread !== job.session?.nativeThread ||
      session.group !== job.session?.group ||
      !keyOk(session.nativeKey) ||
      [
        "agentId",
        "channelId",
        "provider",
        "sourceMessageId",
        "requesterId",
      ].some((k) => !field(fresh[k]) || fresh[k] !== job[k])
    )
      fail();
    const access = job.computerAccess;
    if (
      fresh.access &&
      ["workspaceId", "grantId", "version", "localId", "ownerId"].some(
        (k) => fresh.access[k] !== access?.[k],
      )
    )
      fail();
    if (
      session.canResume !== true ||
      !access ||
      access.ownerId !== fresh.requesterId ||
      source.senderKind !== "human" ||
      job.discussionDepth ||
      !Object.hasOwn(providers, job.provider)
    )
      fail();
    const external = !!session.nativeThread;
    if (
      external &&
      (typeof session.group !== "boolean" || !field(session.nativeThread))
    )
      fail();
    const base = slotFor({ ...fresh, id: session.id });
    const partition = hash(
      scope,
      base,
      session.nativeKey,
      job.provider,
      job.requesterId,
      access.workspaceId,
      access.grantId,
      access.version,
      access.localId,
    );
    const slot = external ? base : partition;
    const home = join(folder, "scope-" + partition);
    await mkdir(home, { recursive: true });
    if (held.has(base)) throw Error("SESSION_BUSY");
    const row = lookup(slot);
    if (session.nativeExpected && !row) fail();
    if (
      row &&
      (row.provider !== job.provider ||
        row.device !== scope ||
        !field(row.thread) ||
        (row.scope && row.scope !== partition))
    )
      fail();
    if (
      external
        ? !row ||
          row.token !==
            tokenFor(session.nativeThread, {
              ...session,
              provider: job.provider,
            })
        : row?.token
    )
      fail();
    const compact = Number.isSafeInteger(session.compactCount)
      ? session.compactCount
      : 0;
    // Only the provider identifier is durable. No prompts, tokens, passwords,
    // tool results or message history are duplicated in the binding store.
    let current = row?.thread;
    let account = row?.account;
    let compacted = false;
    let used = false;
    held.add(base);
    if (!external && job.provider !== "codex") {
      try {
        const identity = await acpSessionAccount({
          provider: job.provider,
          command: command || (await find(job.provider)),
          cwd: home,
        });
        if (account && account !== identity) fail();
        account = identity;
      } catch (error) {
        held.delete(base);
        throw error;
      }
    }
    if (external && job.provider !== "codex") {
      try {
        const check = await catalog(
          {
            provider: job.provider,
            ownerId: fresh.requesterId,
            localId: access.localId,
          },
          current,
        );
        const item = check.items.find((r) => r.id === current);
        if (!item || check.account !== account) fail();
        if (
          !account &&
          (!confirm ||
            (await confirm({
              title: "核对 " + providers[job.provider] + " 登录账号",
              group: session.group,
              detail: [
                "此版本无法自动核对账号，请在本机确认仍使用关联时的登录账号。",
                "「" + clean(item.title) + "」",
                session.group
                  ? "本次回复将发到群聊，所有成员均可见。"
                  : "本次回复将发到你的私信。",
              ].join("\n"),
            })) !== true)
        )
          fail();
      } catch (error) {
        held.delete(base);
        throw error;
      }
    }
    return {
      session,
      cwd: home,
      external,
      get threadId() {
        return current;
      },
      get status() {
        return { native: used, ...(compacted ? { compacted: true } : {}) };
      },
      get compactDue() {
        return !!row && !external && compact > row.compact && !compacted;
      },
      checkAccount(identity) {
        if (!identity || (account && identity !== account)) fail();
        account = identity;
      },
      save(thread, didCompact = false) {
        if (
          !field(thread) ||
          (current && thread !== current) ||
          !held.has(base)
        )
          fail();
        const changed = store(
          (db) =>
            db
              .prepare(
                "INSERT INTO native_binding VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(slot) DO UPDATE SET scope=excluded.scope,account=excluded.account,compact=excluded.compact WHERE thread=excluded.thread AND token IS excluded.token AND (scope IS NULL OR scope=excluded.scope)",
              )
              .run(
                slot,
                scope,
                row?.token || null,
                partition,
                account || null,
                thread,
                job.provider,
                didCompact || compacted || !row ? compact : row.compact,
              ).changes,
        );
        if (!changed) fail();
        current = thread;
        used = true;
        compacted ||= didCompact;
      },
      close() {
        held.delete(base);
      },
    };
  }
  return { list, bind, unlink, open };
}
