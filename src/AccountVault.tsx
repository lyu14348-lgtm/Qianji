import { useEffect, useState } from "react";
import { ArrowSquareOut, LockKey, Plus, Trash } from "@phosphor-icons/react";
import { useLanguage } from "./i18n";

type Props = {
  agentId: string;
  agentName: string;
  workspaceId: string;
  channelId: string;
};
type Vault = NonNullable<
  NonNullable<Window["threeBodyDesktop"]>["accountVault"]
>;
type Data = Awaited<ReturnType<Vault>>;
export function AccountVault(props: Props) {
  const bridge = window.threeBodyDesktop?.accountVault;
  if (!bridge || !props.workspaceId) return null;
  return (
    <LocalSites
      key={JSON.stringify([props.channelId, props.agentId, props.workspaceId])}
      {...props}
      bridge={bridge}
    />
  );
}
function LocalSites({
  agentId,
  agentName,
  workspaceId,
  channelId,
  bridge,
}: Props & { bridge: Vault }) {
  const en = useLanguage() === "en",
    t = (zh: string, eng: string) => (en ? eng : zh);
  const [data, setData] = useState<Data>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [adding, setAdding] = useState(false);
  const [alias, setAlias] = useState("");
  const [site, setSite] = useState("");
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    let active = true;
    bridge("list", { channelId, agentId, workspaceId })
      .then((result) => {
        if (active) setData(result);
      })
      .catch(() => {
        if (active) setData({ items: [], canOpen: false, code: "unavailable" });
      });
    return () => {
      active = false;
    };
  }, [channelId, agentId, workspaceId, bridge, refresh]);
  function reset() {
    setAdding(false);
    setAlias("");
    setSite("");
  }
  async function update(
    action: "add" | "open" | "remove" | "secure" | "revoke",
    id?: string,
  ) {
    if (busy) return;
    setBusy(true);
    setNotice("");
    try {
      const result = await bridge(action, {
        channelId,
        agentId,
        workspaceId,
        ...(action === "add"
          ? { alias: alias.trim(), site: site.trim() }
          : { id }),
      });
      setData(result);
      if (!result.code) {
        if (action === "add") reset();
        setNotice(
          action === "open"
            ? result.items.find((i) => i.id === id)?.hasLogin
              ? t(
                  "已填入登录信息，请核对并提交。",
                  "Sign-in filled. Check it before submitting.",
                )
              : t(
                  "已请求打开浏览器，请在网页中核对登录账号。",
                  "Check the account in your browser.",
                )
            : action === "secure"
              ? t(
                  "登录信息已在本机加密保存。",
                  "Login encrypted on this computer.",
                )
              : action === "revoke"
                ? t("已撤销智能体填入权限。", "Agent access revoked.")
                : action === "remove"
                  ? t("已移除关联。", "Shortcut removed.")
                  : t("已在本机保存。", "Saved on this computer."),
        );
      }
    } catch {
      setData({ items: [], canOpen: false, code: "unavailable" });
    } finally {
      setBusy(false);
    }
  }
  const reasons: Record<string, string> = {
    notFilled: t(
      "没有填入。请核对登录网址、授权和表单。仅支持同一网站、同一页面的账号和密码表单。",
      "Could not fill. Check the sign-in address, access and form. Use a single-page login on the same site.",
    ),
    owner: t(
      "请在本人私信中选择这台电脑上的项目。",
      "Select this computer’s project in your own direct chat.",
    ),
    grant: t(
      "请先为此智能体开启浏览器与软件权限。",
      "Enable browser and app access for this agent first.",
    ),
    storage: t(
      "本机加密存储暂不可用。",
      "Secure local storage is unavailable.",
    ),
    invalid: adding
      ? t(
          "请填写简短别名和网站首页，例如 https://example.com。不要粘贴登录链接。",
          "Use a short label and a homepage such as https://example.com. Leave out sign-in links.",
        )
      : t(
          "请核对登录信息和网站地址。",
          "Check the sign-in details and website address.",
        ),
    full: t(
      "已达 30 个网站，请先移除旧关联。",
      "Remove a shortcut before adding another. The limit is 30.",
    ),
    duplicate: t(
      "此别名已使用，请换一个别名。",
      "Choose a different label. This one is in use.",
    ),
    stale: t(
      "授权或账号已变化，请刷新后重新关联。",
      "Account or access changed. Refresh and add the site again.",
    ),
    busy: t("请先完成上一项确认。", "Finish the previous confirmation first."),
    unavailable: t(
      "暂时无法访问本机的网站关联。",
      "Local site shortcuts are unavailable.",
    ),
  };
  const problem =
    data?.code && data.code !== "cancelled"
      ? reasons[data.code] || reasons.unavailable
      : "";
  return (
    <section className="wk-vault" aria-label={t("账号保险箱", "Account vault")}>
      <div className="wk-title">
        <strong>
          <LockKey size={19} />
          {t("本机保存的网站", "Sites on this computer")}
        </strong>
        {data?.canOpen && !adding && (
          <button
            type="button"
            className="wk-secondary"
            disabled={busy}
            onClick={() => {
              setAdding(true);
              setNotice("");
            }}
          >
            <Plus />
            {t("关联网站", "Add site")}
          </button>
        )}
      </div>
      <p>
        {t(
          "密码仅在这台电脑加密保存，填入指定网站后由你提交。请勿在聊天中发送密码。",
          "Passwords are encrypted on this computer and filled on the saved site. You submit the form. Never send passwords in chat.",
        )}
      </p>
      {data?.canOpen && !adding && !data.items.length && (
        <p className="wk-aside">
          {t(
            "先关联网站，再在电脑弹窗中保存账号并选择是否允许 " +
              agentName +
              " 填入。",
            "Add a website, save your login in the local window, then choose whether " +
              agentName +
              " can request filling.",
          )}
        </p>
      )}
      {data && !data.canOpen && !problem && <p>{reasons.grant}</p>}
      {adding && data?.canOpen && (
        <form
          autoComplete="off"
          className="wk-add-site"
          onSubmit={(e) => {
            e.preventDefault();
            void update("add");
          }}
        >
          <label>
            {t("网站别名", "Site label")}
            <input
              autoFocus
              autoComplete="off"
              spellCheck={false}
              maxLength={36}
              required
              placeholder={t("例如，工作邮箱", "e.g. Work email")}
              value={alias}
              onChange={(e) => setAlias(e.target.value)}
              disabled={busy}
            />
          </label>
          <label>
            {t("网站首页", "Homepage")}
            <input
              type="url"
              autoComplete="off"
              spellCheck={false}
              required
              placeholder="https://example.com"
              maxLength={262}
              value={site}
              onChange={(e) => setSite(e.target.value)}
              disabled={busy}
            />
          </label>
          <p className="wk-warning">
            {t(
              "请勿填写账号、密码或验证码。",
              "Do not enter usernames, passwords or codes.",
            )}
          </p>
          <div className="wk-title">
            <button type="button" disabled={busy} onClick={reset}>
              {t("取消", "Cancel")}
            </button>
            <button
              type="submit"
              className="wk-action"
              disabled={busy || !site.trim() || !alias.trim()}
            >
              {t("在本机确认", "Confirm on this PC")}
            </button>
          </div>
        </form>
      )}
      {data?.items.map((item) => (
        <div
          className="wk-site"
          role="group"
          aria-label={item.alias}
          key={item.id}
        >
          <div className="wk-site-name">
            <div>
              <strong>{item.alias}</strong>
              <small>{item.site}</small>
            </div>
            {item.hasLogin && !item.stale && data.canOpen && (
              <small className="wk-badge">
                {item.delegated
                  ? t("已授权智能体填入", "Agent filling enabled")
                  : t("仅本人填入", "Manual fill only")}
              </small>
            )}
          </div>
          {item.stale && (
            <p className="wk-warning">
              {t(
                "授权已变更，请移除后重新关联。",
                "Access changed. Remove and re-add this site.",
              )}
            </p>
          )}
          {item.hasLogin && item.delegated && !item.stale && data.canOpen && (
            <p>
              {t(
                "在此私信告诉 " +
                  agentName +
                  "「用" +
                  item.alias +
                  "登录」即可请求填入。",
                "In this chat, tell " +
                  agentName +
                  " “Sign in with " +
                  item.alias +
                  "” to request filling.",
              )}
            </p>
          )}
          <div className="wk-site-actions">
            <button
              type="button"
              className={item.hasLogin ? "wk-link" : "wk-secondary"}
              disabled={busy || item.stale || !data.canOpen}
              onClick={() => void update("secure", item.id)}
            >
              {item.hasLogin
                ? t("更新账号", "Edit login")
                : t("保存账号", "Save login")}
            </button>
            <button
              type="button"
              className={item.hasLogin ? "wk-secondary" : "wk-link"}
              disabled={busy || item.stale || !data.canOpen}
              aria-label={
                (item.hasLogin ? t("填入 ", "Fill ") : t("打开 ", "Open ")) +
                item.alias
              }
              onClick={() => void update("open", item.id)}
            >
              <ArrowSquareOut size={17} />
              {item.hasLogin ? t("填入", "Fill") : t("打开", "Open")}
            </button>
            {item.delegated && (
              <button
                type="button"
                className="wk-link"
                disabled={busy}
                aria-label={
                  t("撤销智能体填入权限 ", "Revoke agent access to ") +
                  item.alias
                }
                onClick={() => void update("revoke", item.id)}
              >
                {t("撤销授权", "Revoke")}
              </button>
            )}
            <button
              type="button"
              className="wk-danger"
              disabled={busy}
              aria-label={t("移除 ", "Remove ") + item.alias}
              title={t("移除 ", "Remove ") + item.alias}
              onClick={() => void update("remove", item.id)}
            >
              <Trash size={17} />
            </button>
          </div>
        </div>
      ))}
      {problem && (
        <div role="alert">
          {problem}
          <button
            type="button"
            className="wk-link"
            disabled={busy}
            onClick={() => {
              setNotice("");
              setRefresh((i) => i + 1);
            }}
          >
            {t("刷新", "Refresh")}
          </button>
        </div>
      )}
      <small role="status">
        {!data
          ? t("正在检查本机授权…", "Checking access…")
          : busy
            ? t("请在本机确认…", "Confirm on this computer…")
            : notice}
      </small>
    </section>
  );
}
