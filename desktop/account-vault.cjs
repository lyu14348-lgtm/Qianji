const { createHash, randomUUID } = require("node:crypto");
const { isIP } = require("node:net");
const { join } = require("node:path");
const { DatabaseSync } = require("node:sqlite");

// The web app receives site labels and status only. Login data is entered in
// a separate local window and encrypted independently from the site index.
const scopeFields = ["channelId", "workspaceId", "agentId"];
const extra = {
  list: [],
  add: ["alias", "site"],
  open: ["id"],
  remove: ["id"],
  secure: ["id"],
  revoke: ["id"],
};
const key = (s) => typeof s === "string" && /^[\w-]{1,140}$/.test(s);
const hash = (...args) =>
  createHash("sha256").update(JSON.stringify(args)).digest("hex");
function homepage(url) {
  if (
    typeof url !== "string" ||
    url.length > 262 ||
    !/^https:\/\/(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}\/?$/i.test(
      url,
    )
  )
    return null;
  const host = new URL(url).hostname;
  if (
    host.length > 253 ||
    isIP(host) ||
    /(?:^|\.)xn--|\.(?:localhost|internal|local|lan|home|corp|arpa)$/i.test(
      host,
    )
  )
    return null;
  return "https://" + host;
}
function clean(s) {
  return String(s || "")
    .replace(/[\p{C}\p{Z}]+/gu, " ")
    .trim()
    .slice(0, 70);
}
function label(text) {
  if (
    typeof text !== "string" ||
    !/^[\p{L}\p{N} \-_.（）()]{1,36}$/u.test(text) ||
    /password|token|验证码|密码|口令|密钥/i.test(text)
  )
    return null;
  return text.trim() || null;
}
function createAccountVault({
  origin,
  installationId,
  dataDir,
  request,
  storage,
  confirm,
  open,
  editor,
  fill,
  unavailable = () => false,
}) {
  let generation = 0;
  const valid = (epoch) => generation === epoch && !unavailable();
  const path = join(dataDir, "site-links.sqlite");
  function dbCall(fn) {
    const db = new DatabaseSync(path);
    try {
      db.exec(
        "PRAGMA busy_timeout=1000; PRAGMA secure_delete=ON; CREATE TABLE IF NOT EXISTS sites(scope TEXT NOT NULL,id TEXT PRIMARY KEY,metadata BLOB NOT NULL)",
      );
      db.exec(
        "CREATE TABLE IF NOT EXISTS logins(id TEXT PRIMARY KEY REFERENCES sites(id) ON DELETE CASCADE, revision TEXT NOT NULL, delegated INTEGER NOT NULL, payload BLOB NOT NULL); PRAGMA foreign_keys=ON",
      );
      return fn(db);
    } finally {
      db.close();
    }
  }
  const error = (code) => ({ code, items: [], canOpen: false });
  async function access({ channelId, workspaceId, agentId }) {
    // Resolve principal and scope against the signed-in desktop account. Never
    // accept a caller-supplied owner, installation, server, or rights flag.
    const state = await request("/state");
    const owner = state.me?.id;
    const dm = state.channels?.find(
      (c) =>
        c.id === channelId &&
        c.kind === "direct" &&
        !c.dissolved &&
        c.owner_id === owner &&
        c.members.length === 2 &&
        c.members.includes(owner) &&
        c.members.includes(agentId),
    );
    const agent = state.members?.find(
      (m) =>
        m.id === agentId &&
        m.kind === "agent" &&
        (!m.owner_id || m.owner_id === owner),
    );
    if (!dm || !agent || !key(owner)) return null;
    const workspaces = await request("/computer/workspaces");
    const work = workspaces.find(
      (w) =>
        w.id === workspaceId &&
        w.owner_id === owner &&
        w.installation_id === installationId &&
        w.canManage,
    );
    if (!work) return null;
    const target = (
      await request(
        "/computer/targets?channelId=" + encodeURIComponent(channelId),
      )
    ).targets.find(
      (t) =>
        t.workspaceId === workspaceId &&
        t.agentId === agentId &&
        t.isOwner &&
        t.rights?.mcp === true,
    );
    const grant = work.grants.find(
      (g) =>
        g.agent_id === agentId &&
        g.state === "approved" &&
        g.rights?.mcp === true &&
        g.version === target?.grantVersion,
    );
    const scope = hash(
      origin,
      installationId,
      owner,
      channelId,
      workspaceId,
      agentId,
    );
    return {
      scope,
      grantVersion: grant?.version,
      active:
        work.active && !work.revoked && grant
          ? hash(scope, grant.id, grant.version)
          : null,
      agent: clean(agent.name),
      folder: clean(work.name),
      en: state.me.language === "en",
    };
  }
  async function rows(access) {
    const list = dbCall((db) =>
      db
        .prepare(
          "SELECT s.id,s.metadata,l.revision,l.delegated FROM sites s LEFT JOIN logins l ON s.id=l.id WHERE scope=? ORDER BY s.rowid DESC",
        )
        .all(access.scope),
    );
    const result = [];
    for (const { id, metadata, revision, delegated } of list) {
      const { result: content, shouldReEncrypt } =
        await storage.decryptStringAsync(Buffer.from(metadata));
      const row = JSON.parse(content);
      if (
        row.id !== id ||
        row.scope !== access.scope ||
        !key(id) ||
        label(row.alias) !== row.alias ||
        homepage(row.site) !== row.site
      )
        throw Error("INVALID_SITE");
      if (shouldReEncrypt) {
        const replacement = await storage.encryptStringAsync(content);
        dbCall((db) =>
          db
            .prepare(
              "UPDATE sites SET metadata=? WHERE id=? AND scope=? AND metadata=?",
            )
            .run(replacement, id, access.scope, metadata),
        );
      }
      result.push({
        id,
        alias: row.alias,
        site: row.site,
        stale: row.active !== access.active || !access.active,
        ...(revision ? { hasLogin: true, delegated: delegated === 1 } : {}),
      });
    }
    return result;
  }
  const validLogin = (value, site) => {
    if (
      !value ||
      typeof value.name !== "string" ||
      !value.name.trim() ||
      value.name.length > 254 ||
      /[\r\n\0]/.test(value.name) ||
      typeof value.password !== "string" ||
      !value.password ||
      value.password.length > 1024 ||
      /[\r\n\0]/.test(value.password) ||
      typeof value.delegated !== "boolean" ||
      typeof value.path !== "string" ||
      !/^\/[\w./~%-]{0,255}$/.test(value.path) ||
      value.path.includes("//")
    )
      return false;
    const url = new URL(site + value.path);
    return (
      url.origin === site &&
      url.pathname === value.path &&
      !url.username &&
      !url.password
    );
  };
  function lookup(id, scope) {
    return dbCall((db) =>
      db
        .prepare(
          "SELECT l.* FROM logins l JOIN sites s ON l.id=s.id WHERE s.id=? AND s.scope=?",
        )
        .get(id, scope),
    );
  }
  async function use(item, link, input, epoch, guard, expected) {
    if (!valid(epoch) || !fill || !link.active || item.stale || !item.hasLogin)
      return false;
    const record = lookup(item.id, link.scope);
    if (!record || (expected && record.revision !== expected)) return false;
    const { result } = await storage.decryptStringAsync(
      Buffer.from(record.payload),
    );
    const saved = JSON.parse(result);
    if (
      saved.active !== link.active ||
      saved.id !== item.id ||
      saved.site !== item.site ||
      saved.revision !== record.revision ||
      (expected && !saved.delegated) ||
      !validLogin(saved, item.site)
    )
      return false;
    if (!valid(epoch)) return false;
    const revision = saved.revision;
    // The job lease finishes before the user submits. Keep checking the
    // underlying account grant while the private window is still visible.
    const stillAllowed = async () => {
      if (!valid(epoch)) return false;
      const result = await request(
        "/computer/targets?channelId=" + encodeURIComponent(input.channelId),
      );
      return (
        valid(epoch) &&
        result.targets.some(
          (t) =>
            t.isOwner &&
            t.workspaceId === input.workspaceId &&
            t.agentId === input.agentId &&
            t.grantVersion === link.grantVersion &&
            t.rights?.mcp === true,
        ) &&
        lookup(item.id, link.scope)?.revision === revision
      );
    };
    let used = false,
      released = false;
    return (
      (await fill({
        site: item.site,
        path: saved.path,
        en: link.en,
        stillAllowed,
        claim: async () => {
          if (used || !valid(epoch)) return null;
          used = true;
          if (guard && !(await guard())) return null;
          const fresh = await access(input);
          if (
            !valid(epoch) ||
            !fresh ||
            fresh.active !== link.active ||
            lookup(item.id, link.scope)?.revision !== saved.revision
          )
            return null;
          released = true;
          const credentials = { name: saved.name, password: saved.password };
          saved.name = "";
          saved.password = "";
          return credentials;
        },
      })) === true &&
      released &&
      valid(epoch)
    );
  }
  // Only a human's current private request can select a saved login. An agent
  // cannot choose its own destination, pass credentials or enumerate accounts.
  async function prepare(job) {
    const epoch = generation;
    if (!valid(epoch)) return { blocked: true };
    if (
      !fill ||
      job.discussionDepth ||
      !key(job.id) ||
      !key(job.leaseId) ||
      job.computerAccess?.ownerId !== job.requesterId
    )
      return;
    const input = {
      channelId: job.channelId,
      agentId: job.agentId,
      workspaceId: job.computerAccess?.workspaceId,
    };
    if (!scopeFields.every((k) => key(input[k]))) return;
    async function source() {
      const s = await request("/computer/runs/" + job.id + "/session", "POST", {
        leaseId: job.leaseId,
        installationId,
      });
      if (
        s.session?.group !== false ||
        s.channelId !== input.channelId ||
        s.agentId !== input.agentId ||
        s.sourceMessageId !== job.sourceMessageId ||
        s.requesterId !== job.requesterId ||
        s.access?.ownerId !== s.requesterId ||
        s.access.workspaceId !== input.workspaceId ||
        !s.access.rights?.mcp ||
        s.access.handoff ||
        s.access.version !== job.computerAccess.version ||
        s.access.grantId !== job.computerAccess.grantId
      )
        return;
      return s.sourceBody;
    }
    const body = await source();
    if (
      typeof body !== "string" ||
      !(await storage.isAsyncEncryptionAvailable())
    )
      return;
    const link = await access(input);
    if (!link?.active) return;
    const candidates = (await rows(link)).filter((i) =>
      matchesLogin(body, i.alias),
    );
    if (!candidates.length) return;
    if (candidates.length !== 1) return { blocked: true };
    const [item] = candidates;
    if (!item.delegated || item.stale) return { blocked: true };
    const id = lookup(item.id, link.scope)?.revision;
    if (!id) return { blocked: true };
    let done = false;
    return {
      revision: id,
      run: async () => {
        if (!valid(epoch) || busy || done) return false;
        done = true;
        busy = true;
        try {
          return await use(
            item,
            link,
            input,
            epoch,
            async () => (await source()) === body,
            id,
          );
        } catch {
          return false;
        } finally {
          busy = false;
        }
      },
    };
  }
  async function handle(action, input) {
    const epoch = generation;
    if (!valid(epoch)) return error("unavailable");
    if (
      typeof action !== "string" ||
      !Object.hasOwn(extra, action) ||
      !input ||
      typeof input !== "object" ||
      !scopeFields.every((k) => key(input[k])) ||
      Object.keys(input).some(
        (k) => !scopeFields.includes(k) && !extra[action].includes(k),
      )
    )
      return error("invalid");
    const link = await access(input);
    if (!link) return error("owner");
    if (!(await storage.isAsyncEncryptionAvailable())) return error("storage");
    const items = await rows(link);
    if (!valid(epoch)) return error("stale");
    const state = { items, canOpen: !!link.active };
    if (action === "list") return state;
    const reducing = action === "remove" || action === "revoke";
    if (!reducing && !link.active) return error("grant");
    let item;
    if (action === "add") {
      const alias = label(input.alias);
      const site = homepage(input.site);
      if (!alias || !site) return { ...state, code: "invalid" };
      if (items.length >= 30) return { ...state, code: "full" };
      if (items.some((x) => x.alias.toUpperCase() === alias.toUpperCase()))
        return { ...state, code: "duplicate" };
      item = { id: randomUUID(), alias, site };
    } else {
      item = items.find((x) => x.id === input.id);
      if (
        !item ||
        (!reducing && item.stale) ||
        (action === "revoke" && !item.delegated)
      )
        return { ...state, code: "stale" };
    }
    const en = link.en;
    if (action === "secure") {
      if (!editor || !fill) return error("unavailable");
      const value = await editor({
        site: item.site,
        alias: item.alias,
        agent: link.agent,
        folder: link.folder,
        en,
        replace: !!item.hasLogin,
      });
      if (!value) return { ...state, code: "cancelled" };
      if (!validLogin(value, item.site)) return { ...state, code: "invalid" };
      const revision = randomUUID();
      const blob = await storage.encryptStringAsync(
        JSON.stringify({
          id: item.id,
          site: item.site,
          active: link.active,
          revision,
          name: value.name,
          password: value.password,
          path: value.path,
          delegated: value.delegated,
        }),
      );
      const fresh = await access(input);
      if (!valid(epoch) || !fresh || fresh.active !== link.active)
        return error("stale");
      dbCall((db) =>
        db
          .prepare("INSERT OR REPLACE INTO logins VALUES(?,?,?,?)")
          .run(item.id, revision, Number(value.delegated), blob),
      );
      return { items: await rows(link), canOpen: true };
    }
    const title = {
      add: en ? "Save this site locally?" : "在本机保存这个网站？",
      open: item.hasLogin
        ? en
          ? "Fill this login on the saved website?"
          : "在指定网站填入账号和密码？"
        : en
          ? "Open this site in your default browser?"
          : "在默认浏览器中打开这个网站？",
      remove: en ? "Remove this shortcut?" : "移除此网站关联？",
      revoke: en
        ? "Stop this agent filling the login?"
        : "撤销此智能体的填入权限？",
    }[action];
    const note =
      action === "revoke"
        ? en
          ? "The encrypted login stays on this computer for manual use."
          : "本机保留加密账号，之后只能由你手动填入。"
        : action === "remove" && item.hasLogin
          ? en
            ? "This removes the encrypted login from this computer."
            : "同时删除本机加密保存的登录信息。"
          : action === "open" && item.hasLogin
            ? en
              ? "Verify the website. You submit the form yourself."
              : "请核对网站，填好后由你提交登录。"
            : action === "remove"
              ? en
                ? "The browser’s saved sign-ins are unchanged."
                : "不会删除浏览器已保存的登录信息。"
              : en
                ? "Choose the account in your browser. The agent will not receive a password."
                : "请在浏览器中核对账号。智能体不会获得密码。";
    const detail = [
      item.site,
      item.alias,
      link.agent + " · " + link.folder,
      "",
      note,
    ].join("\n");
    if ((await confirm({ title, detail, en })) !== true)
      return { ...state, code: "cancelled" };
    // A user can switch account or withdraw a grant with this dialog open.
    const fresh = await access(input);
    if (
      !valid(epoch) ||
      !fresh ||
      fresh.scope !== link.scope ||
      fresh.active !== link.active
    )
      return error("stale");
    if (action === "add") {
      const encrypted = await storage.encryptStringAsync(
        JSON.stringify({ ...item, scope: link.scope, active: link.active }),
      );
      dbCall((db) =>
        db
          .prepare("INSERT INTO sites VALUES(?,?,?)")
          .run(link.scope, item.id, encrypted),
      );
    } else if (action === "revoke") {
      const record = lookup(item.id, link.scope);
      if (!record?.delegated) return error("stale");
      const { result } = await storage.decryptStringAsync(
        Buffer.from(record.payload),
      );
      const saved = JSON.parse(result);
      if (
        saved.id !== item.id ||
        saved.site !== item.site ||
        saved.revision !== record.revision ||
        !validLogin(saved, item.site)
      )
        return error("stale");
      const revision = randomUUID();
      const blob = await storage.encryptStringAsync(
        JSON.stringify({ ...saved, delegated: false, revision }),
      );
      const changed = dbCall(
        (db) =>
          db
            .prepare(
              "UPDATE logins SET revision=?,delegated=0,payload=? WHERE id=? AND revision=? AND delegated=1",
            )
            .run(revision, blob, item.id, record.revision).changes,
      );
      if (changed !== 1) return error("stale");
    } else if (action === "remove") {
      dbCall((db) =>
        db
          .prepare("DELETE FROM sites WHERE id=? AND scope=?")
          .run(item.id, link.scope),
      );
    } else if (item.hasLogin) {
      if (!(await use(item, link, input, epoch)))
        return { ...state, code: "notFilled" };
    } else {
      if (!homepage(item.site)) return error("invalid");
      await open(item.site + "/");
    }
    return { items: await rows(link), canOpen: !!link.active };
  }
  let busy = false;
  const bridge = async (action, input) => {
    if (action === "list") {
      try {
        return await handle(action, input);
      } catch {
        return error("unavailable");
      }
    }
    if (busy) return error("busy");
    busy = true;
    try {
      return await handle(action, input);
    } catch {
      return error("unavailable");
    } finally {
      busy = false;
    }
  };
  bridge.prepare = prepare;
  bridge.invalidate = () => {
    generation++;
  };
  return bridge;
}
function matchesLogin(body, alias) {
  const escaped = alias.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern =
    '^(?:(?:请|麻烦)?(?:帮我)?(?:使用|用|通过|调用|填写)\\s*[「“"]?' +
    escaped +
    '[」”"]?\\s*(?:来)?(?:登录|登陆|登入|填入|填充)|(?:请)?(?:登录|登陆|登入|填入|填充)\\s*[「“"]?' +
    escaped +
    '[」”"]?|(?:please )?(?:log in with|sign in with|fill) ' +
    escaped +
    ")\\s*[。.!！]?\\s*$";
  return new RegExp(pattern, "iu").test(body.trim());
}
module.exports = { createAccountVault, matchesLogin };
