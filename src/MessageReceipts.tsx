import { useId, useState } from "react";
import { CaretDown } from "@phosphor-icons/react";
import type { Message, Member, TaskInteraction } from "./types";
import { t as tr } from "./i18n";

type Delivery = Message["deliveries"][number];
const deliveryLabels: Record<string, string> = {
  not_connected: "等待智能体连接",
  waiting_device: "等待在线电脑接入",
  desktop_update_required: "请更新电脑客户端以启用群聊回复",
  waiting_login: "请在电脑上登录对应的智能体",
  cli_missing: "这台电脑还未安装该智能体",
  adapter_unavailable: "此智能体暂不支持群聊回复",
  running: "正在回应",
  queued: "已排队",
  replied: "已回应",
  blocked: "等待执行条件",
  connection_failed: "连接失败，请检查电脑上的智能体是否已登录",
  reply_failed: "已读，回复失败",
  reply_timeout: "回复超时，请稍后重试",
  protocol_rejected: "无法显示智能体的回复，请更新电脑端再试",
  awaiting_approval: "等待电脑所有人审批，请查看通知",
  permission_revoked: "电脑授权已更新或撤销，操作已停止",
  workspace_boundary: "工具请求的路径超出项目范围",
  service_rejected: "服务端拒绝此请求",
  sensitive_input_blocked: "需使用专用验证表单",
  private_window_open: "请先关闭电脑上的账号窗口",
  vault_unavailable: "请检查电脑上的账号保险箱和授权",
  software_not_requested: "未发起软件操作",
  software_access_missing: "此目标尚未授权浏览器与软件",
  tool_not_granted: "本次任务不允许此工具",
  launch_unverified: "已发起打开，尚未确认窗口",
  permission_denied: "所请求的操作未获授权",
  approval_denied: "本次软件操作或命令未获批准",
  execution_failed: "电脑操作未完成，请核对结果后再试",
  workspace_unavailable: "文件夹未登记、已移动或已变更，请在原电脑上重新选择",
  access_check_failed: "暂时无法核实授权，请检查电脑连接",
  program_unavailable: "未找到执行程序",
  file_unavailable: "目标文件不可用或已更改",
  software_failed: "软件工具未能完成操作",
  approval_expired: "本次审批已过期",
  operation_uncertain: "操作结果待确认，请勿重复执行",
  action_format_invalid: "智能体未能生成可执行的操作",
  context_limit: "任务内容过多，请拆成几个步骤再试",
  step_limit: "本轮操作次数已达上限，请继续分段执行",
  outcome_unknown: "回复状态待核对",
  expired: "等待超时，请重新发送",
  cancelled: "任务已取消",
  region_unavailable: "服务暂不支持当前网络地区",
  model_unavailable: "所选模型暂不可用",
  quota_unknown: "无法确认会员额度",
  quota_exhausted: "会员额度已用完",
  login_required: "请在电脑上登录对应的智能体",
  discussion_limit: "本轮回复次数已达上限",
  session_busy: "此会话仍在运行，请稍后再试。",
  session_unavailable: "会话暂不可用，请核对电脑与会话绑定。未另开会话。",
};

const inlineStatuses = new Set([
  "awaiting_approval",
  "operation_uncertain",
  "launch_unverified",
  "outcome_unknown",
  "sensitive_input_blocked",
]);

function summary(rows: Delivery[]) {
  const count = (status: string) =>
    rows.filter((row) => row.status === status).length;
  const replied = count("replied"),
    working = count("running"),
    queued = count("queued");
  const attention = rows.length - replied - working - queued;
  if (attention > 1 && attention === rows.length)
    return tr("{0} 个智能体需关注", { 0: attention });
  return [
    replied && tr("已回复 {0}", { 0: replied }),
    working && tr("处理中 {0}", { 0: working }),
    queued && tr("排队中 {0}", { 0: queued }),
    attention && tr("需关注 {0}", { 0: attention }),
  ]
    .filter(Boolean)
    .join(" · ");
}

export function MessageReceipts({
  message,
  members,
  requests,
  onOpenRequest,
  onApprovals,
  onRequestReplies,
}: {
  message: Message;
  members: Member[];
  requests: TaskInteraction[];
  onOpenRequest: (id: string) => void;
  onApprovals: () => void;
  onRequestReplies?: () => Promise<void>;
}) {
  const [expanded, setExpanded] = useState<"reads" | "replies" | null>(null);
  const detailsId = useId();
  const open = expanded === "reads";
  const [requesting, setRequesting] = useState(false),
    [requestError, setRequestError] = useState("");
  const reads = message.reads || [],
    read = reads.filter((r) => r.readAt !== null),
    unread = reads.filter((r) => r.readAt === null);
  const name = (id: string) =>
    members.find((m) => m.id === id)?.name || tr("成员");
  const deliveries = message.deliveries.filter(
    (d) =>
      d.status !== "platform_received" &&
      !(
        d.status === "running" &&
        requests.some((r) => r.agentName === name(d.memberId))
      ),
  );
  const rows = deliveries.filter((d) => !inlineStatuses.has(d.status));
  const inline = deliveries.filter((d) => inlineStatuses.has(d.status));
  const showReplies = expanded === "replies" && rows.length > 1;
  function status(d: Delivery) {
    if (
      d.status === "running" &&
      (message.computerTarget?.agentId === d.memberId ||
        message.computerTargets?.some((t) => t.agentId === d.memberId))
    )
      return tr("电脑已接收，正在处理");
    return tr(
      Object.hasOwn(deliveryLabels, d.status)
        ? deliveryLabels[d.status]
        : "状态待核对",
    );
  }
  return (
    <>
      {!!reads.length && (
        <button
          className="read-receipt-button"
          onClick={() => setExpanded(open ? null : "reads")}
          aria-expanded={open}
        >
          {read.length === reads.length
            ? tr("全部已读")
            : `${read.length} ${tr("已读")} · ${unread.length} ${tr("未读")}`}
        </button>
      )}
      {rows.length === 1 && (
        <span className="delivery-single">
          {name(rows[0].memberId)} · {status(rows[0])}
        </span>
      )}
      {rows.length > 1 && (
        <button
          type="button"
          className="reply-summary"
          aria-expanded={showReplies}
          aria-controls={showReplies ? detailsId : undefined}
          onClick={() => setExpanded(showReplies ? null : "replies")}
        >
          {summary(rows)}
          <CaretDown size={13} aria-hidden="true" />
        </button>
      )}
      {inline.map((d) => (
        <span key={d.memberId} className="delivery-important">
          {name(d.memberId)} · {status(d)}
        </span>
      ))}
      {requests.map((r) => (
        <button
          key={r.id}
          className="task-open"
          onClick={() => onOpenRequest(r.id)}
        >
          {r.agentName} · {tr("等待你处理")}
        </button>
      ))}
      {message.deliveries.some((d) => d.status === "awaiting_approval") && (
        <button className="task-open" onClick={onApprovals}>
          {tr("查看审批")}
        </button>
      )}
      {onRequestReplies && (
        <button
          className="read-receipt-button"
          disabled={requesting}
          onClick={async () => {
            setRequesting(true);
            setRequestError("");
            try {
              await onRequestReplies();
            } catch (e) {
              setRequestError((e as Error).message);
            } finally {
              setRequesting(false);
            }
          }}
        >
          {requesting ? tr("正在邀请智能体…") : tr("邀请智能体回应")}
        </button>
      )}
      {requestError && <span role="alert">{requestError}</span>}
      {open && reads.length > 0 && (
        <div className="read-receipt-detail">
          <span>
            {tr("已读")} ·{" "}
            {read.map((r) => name(r.memberId)).join("、") || tr("暂无")}
          </span>
          <span>
            {tr("未读")} ·{" "}
            {unread.map((r) => name(r.memberId)).join("、") || tr("暂无")}
          </span>
        </div>
      )}
      {showReplies && (
        <ul
          id={detailsId}
          className="reply-detail"
          aria-label={tr("智能体回复详情")}
        >
          {rows.map((d) => (
            <li key={d.memberId}>
              <strong>{name(d.memberId)}</strong>
              <span>{status(d)}</span>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
