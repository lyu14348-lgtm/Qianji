import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  Monitor,
  CaretDown,
  GearSix,
  ArrowClockwise,
  Check,
  ChatsCircle,
  ShieldCheck,
  CaretRight,
  Lightning,
  MagnifyingGlass,
  X,
} from "@phosphor-icons/react";
import { api, storage } from "./api";
import type {
  ComputerTarget,
  ExecutionTarget,
  Mention,
  Message,
  Member,
} from "./types";
import { useLanguage } from "./i18n";
import "./execution.css";

const keyOf = (t?: ComputerTarget | null) =>
  t ? [t.agentId, t.workspaceId, t.grantVersion].join(":") : "";
const describe = (t: ExecutionTarget) =>
  [t.deviceName, t.agentName, t.projectName, t.workspaceName]
    .filter(Boolean)
    .join(" · ");
const binding = ({
  agentId,
  workspaceId,
  grantVersion,
}: ComputerTarget): ComputerTarget => ({ agentId, workspaceId, grantVersion });
type Choice =
  | ComputerTarget
  | "chat"
  | {
      mode: "chat" | "automatic";
      preferred: ComputerTarget;
    }
  | undefined;

// Persist the explicit choice only. Freshness and scope always come from the server.
// A revoked or changed selection must not silently fall back to another computer.
export function useExecutionTargets(
  userId: string | undefined,
  channelId: string | undefined,
  active: boolean,
  epoch: number,
  direct = false,
) {
  const scope =
    userId && channelId ? "tb:target:" + userId + ":" + channelId : "";
  const [choice, setChoice] = useState<{ scope: string; value: Choice }>();
  const [panel, setPanel] = useState<{
    scope: string;
    guided: boolean;
    matching?: boolean;
  }>();
  useEffect(() => {
    if (!active || panel?.scope !== scope) setPanel(undefined);
  }, [active, scope, panel?.scope]);
  const [result, setResult] = useState<{
    scope: string;
    targets: ExecutionTarget[];
    error?: string;
  }>();
  const [revision, setRevision] = useState(0);
  const [refresh, setRefresh] = useState<"checking" | "done" | "">("");
  const reload = useCallback(() => {
    setRefresh("checking");
    setRevision((n) => n + 1);
  }, []);
  useEffect(() => {
    if (!refresh) return;
    const timer = setTimeout(
      () => setRefresh(""),
      refresh === "checking" ? 10000 : 2400,
    );
    return () => clearTimeout(timer);
  }, [refresh]);
  useEffect(() => {
    if (!active || !scope || !channelId) return;
    const endpoint =
      "/computer/targets?channelId=" + encodeURIComponent(channelId);
    const controller = new AbortController();
    let fetching = false;
    async function load() {
      if (fetching) return;
      fetching = true;
      try {
        const { targets } = await api<{ targets: ExecutionTarget[] }>(
          endpoint,
          "GET",
          undefined,
          { signal: controller.signal, cache: "no-store" },
        );
        if (!Array.isArray(targets))
          throw new Error("Missing execution targets");
        if (!controller.signal.aborted) {
          setResult({ scope, targets });
          setRefresh((state) => (state === "checking" ? "done" : state));
        }
      } catch (e) {
        if (!controller.signal.aborted) {
          setResult({ scope, targets: [], error: (e as Error).message });
          setRefresh("");
        }
      } finally {
        fetching = false;
      }
    }
    void load();
    const timer = setInterval(load, 15000);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, [scope, active, channelId, epoch, revision]);

  const value = scope
    ? choice?.scope === scope
      ? choice.value
      : storage.get<Choice>(scope, undefined)
    : undefined;
  const saved =
    value && value !== "chat" && typeof value === "object" && "mode" in value
      ? value
      : null;
  const discussionOnly = value === "chat" || saved?.mode === "chat";
  const preferred =
    saved?.preferred ||
    (value && typeof value === "object" && "agentId" in value
      ? value
      : undefined);
  const target = discussionOnly ? undefined : preferred;
  const automatic = !discussionOnly && (!target || saved?.mode === "automatic");
  const data = result?.scope === scope ? result : null;
  const targets = data?.targets || [];
  const current = targets.find((item) => keyOf(item) === keyOf(target));
  const remembered = targets.find((item) => keyOf(item) === keyOf(preferred));
  const stale = !!target && !!data && !data.error && !current;
  function choose(key: string) {
    const selected = targets.find((item) => keyOf(item) === key);
    if (key && key !== "chat" && !selected) return false;
    let next: Choice;
    if (key === "chat")
      next = direct && preferred ? { mode: "chat", preferred } : "chat";
    else if (direct && (!key || panel?.matching)) {
      const match =
        selected ||
        remembered ||
        (!preferred && targets.length === 1 ? targets[0] : undefined);
      if (!match) {
        setPanel({ scope, guided: !!panel?.guided, matching: true });
        return false;
      }
      if (match) next = { mode: "automatic", preferred: binding(match) };
    } else next = selected && binding(selected);
    setPanel(undefined);
    setChoice({ scope, value: next });
    try {
      if (next) storage.put(scope, next);
      else storage.remove(scope);
    } catch {
      // The current choice still works in this window.
    }
    return true;
  }
  return {
    targets,
    target,
    sendTarget:
      target ??
      (direct && !discussionOnly && targets.length === 1
        ? binding(targets[0])
        : undefined),
    current,
    direct,
    automatic,
    remembered,
    refresh,
    discussionOnly,
    stale,
    error: data?.error,
    loading: !data,
    panel: active && panel?.scope === scope ? panel : undefined,
    openPicker: (guided = false) => setPanel({ scope, guided }),
    closePicker: () => setPanel(undefined),
    choose,
    reload,
  };
}

export function ExecutionPicker({
  execution,
  members,
  mentions,
  disabled,
  onOpen,
  onChoose,
  onManage,
  onApproval,
}: {
  execution: ReturnType<typeof useExecutionTargets>;
  members: Member[];
  mentions: Mention[];
  disabled: boolean;
  onOpen: () => void;
  onChoose: () => void;
  onManage: () => void;
  onApproval: (target: ExecutionTarget) => void;
}) {
  const language = useLanguage();
  const t = (zh: string, en: string) => (language === "en" ? en : zh);
  const {
    targets,
    target,
    current,
    discussionOnly,
    stale,
    error,
    loading,
    choose,
    reload,
    panel,
    closePicker,
  } = execution;
  const suffix = (item: ExecutionTarget) =>
    targets.some(
      (other) => other !== item && describe(other) === describe(item),
    )
      ? " · #" + item.workspaceId.slice(-6)
      : "";
  const agents = members.filter((m) => m.kind === "agent");
  const intended = mentions.length
    ? agents.filter((m) => mentions.some((item) => item.memberId === m.id))
    : agents;
  const all = mentions.some((m) => m.kind === "all");
  const eligible = targets.filter((item) =>
    intended.some((m) => m.id === item.agentId),
  );
  const single = intended.length === 1 && !all;
  const auto = single && eligible.length === 1 ? eligible[0] : undefined;
  const displayed = current || (!target && !discussionOnly ? auto : undefined);
  const conflict =
    !!target &&
    !!mentions.length &&
    (all || intended.length !== 1 || intended[0].id !== target.agentId);
  const offline = displayed && !displayed.online;
  // The chat-specific decision is returned separately from the folder default.
  // A grant alone is never evidence that this conversation auto-approves.
  const approvalText = (item: ExecutionTarget) => {
    if (!item.online) return t("电脑离线", "Computer offline");
    if (!item.rights.execute && !item.rights.mcp)
      return t("文件权限", "File access");
    if (item.isOwner === false) return t("电脑主人确认", "Owner review");
    if (item.isOwner !== true || typeof item.autoApprove !== "boolean")
      return t("待核对", "Not verified");
    return item.autoApprove
      ? t("本人任务自动审批", "My tasks auto-approved")
      : t("每次询问", "Ask each time");
  };
  const rights = (item: ExecutionTarget) =>
    [
      item.rights.read && t("读取", "Read"),
      item.rights.write && t("编辑", "Edit"),
      item.rights.execute && t("命令", "Commands"),
      item.rights.mcp && t("浏览器与软件", "Browser & software"),
      item.online &&
        (item.rights.execute || item.rights.mcp) &&
        approvalText(item),
    ]
      .filter(Boolean)
      .join(" · ");
  const { automatic, remembered, direct, refresh } = execution;
  const matching = !!panel?.matching;
  const multiple = automatic && !target && single && eligible.length > 1;
  const autoLabel = t("自动匹配", "Automatic");
  const chatLabel = t("仅讨论", "Chat only");
  const title = discussionOnly
    ? chatLabel
    : loading
      ? t("正在核对…", "Checking…")
      : error
        ? t("核对失败", "Check failed")
        : stale
          ? t("授权已变化", "Access changed")
          : conflict
            ? t("提及不匹配", "Check mentions")
            : multiple
              ? t("选择电脑", "Choose computer")
              : current && !automatic
                ? current.deviceName
                : !single && (all || !mentions.length)
                  ? t("群聊讨论", "Group chat")
                  : autoLabel;
  const notice = error
    ? t(
        "暂时无法核对授权，请刷新重试。",
        "Unable to check access. Refresh to retry.",
      )
    : matching && !targets.length
      ? t(
          "请先在管理授权中设置电脑和文件夹，或选择仅讨论。",
          "Set up access first or choose chat only.",
        )
      : matching && targets.length
        ? t(
            "请选择默认电脑和文件夹，仅在本机的这条私信中记住。",
            "Choose a default for this private chat on this device.",
          )
        : stale
          ? t("电脑或授权已变化，请重新选择。", "Access changed. Select again.")
          : conflict
            ? t(
                "所选电脑与 @ 的智能体不匹配，请重新选择或自动匹配。",
                "Change the target to match your mentions or use automatic routing.",
              )
            : multiple
              ? t(
                  "有 " +
                    eligible.length +
                    " 个选项。请选择电脑和文件夹，或仅讨论。",
                  "Choose one of " + eligible.length + " targets or chat only.",
                )
              : offline
                ? t(
                    "电脑离线，任务不会自动转到其他电脑。",
                    "This computer is offline. Tasks will not switch computers.",
                  )
                : "";
  const onlineText = (item: ExecutionTarget) =>
    item.online ? t("在线", "Online") : t("离线", "Offline");
  const autoHint =
    direct && remembered
      ? t("本次私信默认使用 · ", "Saved target · ") +
        describe(remembered) +
        suffix(remembered)
      : single
        ? auto
          ? describe(auto)
          : direct && eligible.length
            ? t(
                "在本机记住这条私信常用的电脑和文件夹",
                "Choose a default for this chat on this device",
              )
            : t(
                "仅匹配已授权的电脑和文件夹",
                "Use an authorized computer and folder",
              )
        : t(
            "按群聊和 @ 提及分派，@ 所有人仅讨论",
            "Route by group and mentions. @everyone is chat only.",
          );
  const button = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const open = !!panel && !disabled;
  const [filter, setFilter] = useState("");
  const canFilter = targets.length > 4;
  const matches =
    canFilter && filter.trim()
      ? targets.filter((item) =>
          (describe(item) + suffix(item))
            .toLocaleLowerCase()
            .includes(filter.trim().toLocaleLowerCase()),
        )
      : targets;
  useEffect(() => {
    if (!open || !canFilter) setFilter("");
  }, [open, canFilter]);
  useLayoutEffect(() => {
    const el = dialog.current;
    const anchor = button.current;
    const composer = anchor?.closest(".execution-strip");
    if (!open || !el || !anchor || !composer) return;
    const place = () => {
      const rect = composer.getBoundingClientRect();
      el.style.setProperty(
        "--target-left",
        anchor.getBoundingClientRect().left + "px",
      );
      el.style.setProperty(
        "--target-bottom",
        window.innerHeight - rect.top + 8 + "px",
      );
    };
    place();
    el.showModal();
    const observer = new ResizeObserver(place);
    observer.observe(composer);
    window.addEventListener("resize", place);
    return () => {
      window.removeEventListener("resize", place);
      observer.disconnect();
      el.close();
    };
  }, [open]);
  function select(key: string) {
    if (choose(key)) onChoose();
  }
  const summary = displayed
    ? [
        describe(displayed) + suffix(displayed),
        onlineText(displayed),
        rights(displayed),
      ].join(" · ")
    : discussionOnly
      ? t("仅讨论，不操作电脑", "Chat only, no computer actions")
      : autoHint;
  const ModeIcon = discussionOnly
    ? ChatsCircle
    : automatic && !multiple
      ? Lightning
      : Monitor;
  const Mark = <Check size={18} weight="bold" aria-hidden />;
  const review =
    !conflict && !error && !loading && !stale && !discussionOnly && displayed;
  const scopeName = direct ? t("本次私信", "Private chat") : t("本群", "Group");
  const automaticApproval =
    !!review &&
    review.online &&
    review.isOwner === true &&
    review.autoApprove === true &&
    (review.rights.mcp || review.rights.execute);
  const fileOnly = !!review && !review.rights.mcp && !review.rights.execute;
  return (
    <div className="execution-strip">
      <button
        ref={button}
        type="button"
        className={"execution-target" + (notice ? " needs-attention" : "")}
        title={
          disabled
            ? t(
                "消息发送中，暂时无法更改电脑。",
                "The target is locked until this message is confirmed.",
              )
            : [notice, summary].filter(Boolean).join(" ")
        }
        aria-label={
          t("执行电脑和文件夹", "Computer and folder") +
          " · " +
          title +
          (displayed ? " · " + summary : "")
        }
        aria-haspopup="dialog"
        aria-expanded={open}
        disabled={disabled}
        onClick={onOpen}
      >
        <ModeIcon size={16} weight="duotone" aria-hidden />
        <span>{title}</span>
        {multiple && <b>{eligible.length}</b>}
        {displayed && !conflict && (
          <>
            <small>
              {[
                (!current || automatic) && displayed.deviceName,
                displayed.workspaceName,
              ]
                .filter(Boolean)
                .join(" · ")}
              {suffix(displayed)}
            </small>
            {offline && <strong>{onlineText(displayed)}</strong>}
          </>
        )}
        <CaretDown size={12} weight="bold" aria-hidden />
      </button>
      {review ? (
        <button
          className={
            "execution-approval" + (automaticApproval ? " automatic" : "")
          }
          type="button"
          disabled={disabled}
          title={[
            scopeName,
            review.agentName,
            review.deviceName,
            approvalText(review),
          ].join(" · ")}
          aria-label={[
            scopeName,
            approvalText(review),
            fileOnly
              ? t("管理授权", "Manage access")
              : t("审批设置", "Approval settings"),
          ].join(" · ")}
          onClick={() => (fileOnly ? onManage() : onApproval(review))}
        >
          <ShieldCheck size={18} aria-hidden />
          <span className="execution-scope">{scopeName} · </span>
          <strong>{approvalText(review)}</strong>
          <CaretRight size={14} aria-hidden />
        </button>
      ) : discussionOnly ? (
        <span className="execution-context">
          {t("不操作电脑", "No computer actions")}
        </span>
      ) : !loading && !error && targets.length === 0 ? (
        <button
          className="execution-approval"
          type="button"
          onClick={onManage}
          disabled={disabled}
        >
          <GearSix size={17} aria-hidden />
          {t("设置电脑权限", "Set up access")}
        </button>
      ) : !direct && !target && !single && !all && !mentions.length ? (
        <span className="execution-context">
          {t("@ 智能体分配任务", "@ an agent to assign a task")}
        </span>
      ) : null}
      {open &&
        createPortal(
          <dialog
            ref={dialog}
            className="execution-picker"
            aria-label={t("执行方式", "Execution mode")}
            onCancel={closePicker}
            onClick={(e) => {
              if (e.target === e.currentTarget) closePicker();
            }}
          >
            <div className="execution-panel">
              <header>
                <strong>{t("执行方式", "Execution mode")}</strong>
                <button
                  type="button"
                  aria-label={t("关闭", "Close")}
                  onClick={closePicker}
                >
                  <X size={17} />
                </button>
              </header>
              {(notice || panel?.guided) && (
                <p role="status">
                  {notice}
                  {panel?.guided && t("草稿已保留。", " Draft saved.")}
                </p>
              )}
              <div className="execution-options">
                <button
                  type="button"
                  aria-pressed={matching || (automatic && !multiple && !stale)}
                  onClick={() => select("")}
                >
                  <Lightning size={20} weight="duotone" aria-hidden />
                  <span>
                    <strong>{autoLabel}</strong>
                    <small>{autoHint}</small>
                  </span>
                  {(matching || (automatic && !multiple && !stale)) && Mark}
                </button>
                <button
                  type="button"
                  aria-pressed={!matching && discussionOnly}
                  onClick={() => select("chat")}
                >
                  <ChatsCircle size={20} weight="duotone" aria-hidden />
                  <span>
                    <strong>{chatLabel}</strong>
                    <small>
                      {t(
                        "智能体只回复消息，不操作电脑",
                        "Agents reply without operating computers",
                      )}
                    </small>
                  </span>
                  {!matching && discussionOnly && Mark}
                </button>
                <div className="execution-heading">
                  {matching
                    ? t(
                        "选择默认电脑和文件夹",
                        "Choose a default computer and folder",
                      )
                    : t("指定电脑和文件夹", "Computer and folder")}
                  {!!targets.length && <span>{targets.length}</span>}
                </div>
                {!targets.length && (
                  <small>
                    {loading
                      ? t("正在核对授权…", "Checking access…")
                      : error
                        ? t("暂时无法获取电脑列表", "Computers unavailable")
                        : t(
                            "暂无电脑授权，仍可聊天",
                            "No computer access. You can still chat.",
                          )}
                  </small>
                )}
                {canFilter && (
                  <label className="computer-search">
                    <MagnifyingGlass size={16} aria-hidden />
                    <input
                      type="search"
                      placeholder={t(
                        "搜索电脑、项目或文件夹",
                        "Search computers, projects or folders",
                      )}
                      aria-label={t(
                        "搜索已授权的电脑",
                        "Search authorized computers",
                      )}
                      value={filter}
                      onChange={(e) => setFilter(e.target.value)}
                    />
                  </label>
                )}
                {canFilter && !matches.length && (
                  <small>
                    {t(
                      "没有匹配的电脑，请换个名称搜索",
                      "No match. Try a different name.",
                    )}
                  </small>
                )}
                {matches.map((item) => {
                  const selected =
                    !automatic && !matching && keyOf(item) === keyOf(target);
                  return (
                    <button
                      key={keyOf(item)}
                      className="computer-option"
                      type="button"
                      aria-pressed={selected}
                      onClick={() => select(keyOf(item))}
                    >
                      <Monitor size={20} weight="duotone" aria-hidden />
                      <span>
                        <span className="computer-option-title">
                          <strong>
                            {item.deviceName} · {item.agentName}
                            {suffix(item)}
                          </strong>
                          <small
                            className={item.online ? "is-online" : "is-offline"}
                          >
                            {onlineText(item)}
                          </small>
                        </span>
                        <small>
                          {item.projectName} / {item.workspaceName}
                        </small>
                        <small>{rights(item)}</small>
                      </span>
                      {selected && Mark}
                    </button>
                  );
                })}
              </div>
              <footer>
                <button type="button" onClick={reload} disabled={loading}>
                  <ArrowClockwise size={16} aria-hidden />
                  {refresh === "checking"
                    ? t("刷新中…", "Refreshing…")
                    : refresh === "done"
                      ? t("已刷新", "Refreshed")
                      : t("刷新", "Refresh")}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    closePicker();
                    onManage();
                  }}
                >
                  <GearSix size={16} aria-hidden />
                  {t("管理授权与预设", "Manage access and presets")}
                </button>
              </footer>
            </div>
          </dialog>,
          document.body,
        )}
    </div>
  );
}

export function ExecutionReceipt({ message }: { message: Message }) {
  const targets = message.computerTargets?.length
    ? message.computerTargets
    : message.computerTarget
      ? [message.computerTarget]
      : [];
  return targets.map((target) => (
    <div key={keyOf(target)} className="execution-receipt">
      <Monitor size={14} aria-hidden />
      {describe(target)}
    </div>
  ));
}
