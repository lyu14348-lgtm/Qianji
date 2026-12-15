import { useEffect, useRef, useState } from "react";
import { ArrowRight, ShieldCheck } from "@phosphor-icons/react";
import { api, ApiError } from "./api";
import { useLanguage } from "./i18n";
import type { TaskInteraction, Channel } from "./types";

type Detail = TaskInteraction & { target?: string; image?: string };
type Decision = "submit" | "cancel" | "manual";
export function trustedRequestOrigin({ protocol, hostname }: Location) {
  return (
    protocol === "https:" ||
    (protocol === "http:" &&
      (hostname === "localhost" ||
        hostname === "[::1]" ||
        /^127(?:\.\d{1,3}){3}$/.test(hostname)))
  );
}
const kindLabels = {
  question: ["补充信息", "Answer a question"],
  confirm: ["确认步骤", "Confirm a step"],
  qr: ["扫码验证", "Scan to verify"],
  code: ["验证码验证", "Verify with a code"],
  phone: ["填写手机号", "Enter a phone number"],
  file: ["确认发送文件", "Confirm file sharing"],
};

export function TaskRequests({
  requests,
  onOpen,
}: {
  requests: TaskInteraction[];
  onOpen: (id: string) => void;
}) {
  const en = useLanguage() === "en";
  if (!requests.length) return null;
  return (
    <div className="task-requests" aria-live="polite">
      {requests.map((r) => (
        <button key={r.id} type="button" onClick={() => onOpen(r.id)}>
          <ShieldCheck size={18} />
          <span>
            <strong>
              {en ? "Needs you" : "等待你处理"} ·{" "}
              {kindLabels[r.kind][en ? 1 : 0]}
            </strong>
            <small>
              {[r.agentName, r.deviceName, r.workspaceName].join(" · ")}
            </small>
          </span>
          <ArrowRight size={16} />
        </button>
      ))}
    </div>
  );
}

export function TaskRequestDetail({
  request,
  channel,
  owner,
  requester,
  onFinished,
}: {
  request: TaskInteraction;
  channel?: Channel;
  owner: string;
  requester?: string;
  onFinished: (note: string) => void;
}) {
  const en = useLanguage() === "en";
  const t = (zh: string, english: string) => (en ? english : zh);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [remaining, setRemaining] = useState(
    Math.ceil((request.expires - Date.now()) / 1000),
  );
  // Keep private values out of chat drafts, application state, and storage.
  const input = useRef<HTMLInputElement>(null);
  const sending = useRef(false);
  const endpoint = "/computer/interactions/" + encodeURIComponent(request.id);
  const finished = useRef(onFinished);
  const active = useRef(false);
  finished.current = onFinished;
  const expired = t(
    "请求已处理或失效，已刷新任务。",
    "Request resolved or expired. Task refreshed.",
  );
  useEffect(() => {
    if (!trustedRequestOrigin(window.location)) return;
    const controller = new AbortController();
    active.current = true;
    const tick = () => {
      const seconds = Math.ceil((request.expires - Date.now()) / 1000);
      setRemaining(seconds);
      if (seconds <= 0) finished.current(expired);
    };
    const timer = setInterval(tick, 1000);
    setError("");
    void api<Detail>(endpoint, "GET", undefined, {
      cache: "no-store",
      redirect: "error",
      signal: controller.signal,
    })
      .then((data) => {
        if (controller.signal.aborted) return;
        if (
          data.id !== request.id ||
          data.jobId !== request.jobId ||
          data.kind !== request.kind ||
          data.channelId !== request.channelId ||
          data.sourceMessageId !== request.sourceMessageId ||
          data.expires <= Date.now()
        ) {
          finished.current(expired);
          return;
        }
        setDetail(data);
      })
      .catch((e) => {
        if (controller.signal.aborted) return;
        if (
          e instanceof ApiError &&
          [401, 403, 404, 409, 410].includes(e.status)
        )
          finished.current(expired);
        else setError((e as Error).message);
      });
    return () => {
      active.current = false;
      controller.abort();
      clearInterval(timer);
    };
  }, [
    endpoint,
    attempt,
    request.expires,
    request.id,
    request.jobId,
    request.channelId,
    request.sourceMessageId,
    request.kind,
    expired,
  ]);
  if (!trustedRequestOrigin(window.location))
    return (
      <p role="alert">
        {t(
          "请使用 HTTPS 连接或本机客户端处理任务请求。",
          "Use an HTTPS connection or this computer’s local client to handle requests.",
        )}
      </p>
    );
  if (remaining <= 0) return null;
  if (!detail)
    return error ? (
      <div role="alert">
        {error}{" "}
        <button type="button" onClick={() => setAttempt((v) => v + 1)}>
          {t("重试", "Retry")}
        </button>
      </div>
    ) : (
      <p>{t("正在核对任务…", "Checking request…")}</p>
    );

  const { kind, target, image } = detail;
  const privateInput = kind === "phone" || kind === "code";
  const hasInput = privateInput || kind === "question";
  const scan = kind === "qr";
  const validImage =
    scan &&
    image &&
    /^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/]+=*$/.test(image);
  const allowed =
    (!scan || !!validImage) &&
    (!(privateInput || scan || kind === "file") || !!target?.trim());
  const submit = async (decision: Decision) => {
    if (sending.current) return;
    if (Date.now() >= request.expires) return finished.current(expired);
    const value = input.current?.value.trim();
    if (decision === "submit") {
      if (!allowed) return;
      if (hasInput && !value)
        return setError(t("请先填写内容。", "Enter a value first."));
      if (kind === "phone" && !/^\+?[0-9]{6,16}$/.test(value!))
        return setError(
          t(
            "请填写 6 至 16 位数字，可带国际区号。",
            "Use 6 to 16 digits with an optional leading +.",
          ),
        );
      if (kind === "code" && !/^[0-9]{4,10}$/.test(value!))
        return setError(
          t(
            "请填写 4 至 10 位数字，其他验证码请在原页面完成。",
            "Use 4 to 10 digits. Enter other codes on the original page.",
          ),
        );
    }
    sending.current = true;
    if (input.current && privateInput) input.current.value = "";
    setBusy(true);
    setError("");
    try {
      await api(
        endpoint + "/answer",
        "POST",
        {
          decision,
          ...(decision === "submit" && hasInput ? { value } : {}),
        },
        { cache: "no-store", redirect: "error" },
      );
      if (!active.current) return;
      finished.current(
        decision === "cancel"
          ? t("已拒绝本次请求。", "Request declined.")
          : t(
              "已回复，后续进度请看原会话。",
              "Response sent. See the original conversation for progress.",
            ),
      );
    } catch (e) {
      if (!active.current) return;
      if (e instanceof ApiError && [401, 403, 404, 409, 410].includes(e.status))
        finished.current(expired);
      else
        setError(
          e instanceof ApiError
            ? e.message
            : t(
                "未收到回执，请先核对原任务状态。",
                "No receipt. Check the original task before retrying.",
              ),
        );
    } finally {
      sending.current = false;
      if (active.current) setBusy(false);
    }
  };
  return (
    <section className="task-request">
      <header>
        <h3>{kindLabels[kind][en ? 1 : 0]}</h3>
        <small>
          {t("剩余 ", "Expires in ")}
          {Math.floor(remaining / 60)}:{String(remaining % 60).padStart(2, "0")}
        </small>
      </header>
      <dl>
        <div>
          <dt>{t("来源会话", "Conversation")}</dt>
          <dd>{channel?.name || t("原会话", "Original conversation")}</dd>
        </div>
        <div>
          <dt>{t("任务发起人", "Requested by")}</dt>
          <dd>
            {detail.requesterName ||
              requester ||
              t("请核对原消息", "Check the original message")}
          </dd>
        </div>
        <div>
          <dt>{t("电脑所有人", "Computer owner")}</dt>
          <dd>{detail.ownerName || owner}</dd>
        </div>
        <div>
          <dt>{t("执行电脑", "Computer")}</dt>
          <dd>{detail.deviceName}</dd>
        </div>
        <div>
          <dt>{t("智能体", "Agent")}</dt>
          <dd>{detail.agentName}</dd>
        </div>
        <div>
          <dt>{t("工作文件夹", "Folder")}</dt>
          <dd>{detail.workspaceName}</dd>
        </div>
        {target && (
          <div>
            <dt>
              {kind === "file"
                ? t("分享范围", "Audience")
                : t("目标", "Target")}
            </dt>
            <dd dir="auto">
              {en && kind === "file"
                ? target
                    .replace(/^本人私信/, "Your private chat")
                    .replace(/^群内所有成员/, "All group members")
                : target}
            </dd>
          </div>
        )}
      </dl>
      <p>
        {kind === "file"
          ? t(
              "确认将这份文件发送到原会话？",
              "Share this file in the original conversation?",
            )
          : detail.prompt}
      </p>
      {kind === "file" && channel?.kind === "group" && (
        <p className="execution-warning">
          {t(
            "群内所有成员都能下载，请先核对文件和接收范围。",
            "Everyone in the group can download this file. Check the file and recipients first.",
          )}
        </p>
      )}
      {(privateInput || scan) && (
        <p className="execution-warning">
          {t(
            "仅处理你本人发起的登录。请核对网站、账号和目标窗口，不确定时拒绝。",
            "Only continue if you started this sign-in. Verify the site, account and window. Decline if unsure.",
          )}
        </p>
      )}
      {!allowed && (
        <p role="alert">
          {t(
            "无法核对目标或二维码，请拒绝本次请求。",
            "The target or QR code could not be verified. Decline this request.",
          )}
        </p>
      )}
      {validImage && (
        <>
          <img alt={t("本次登录二维码", "Sign-in QR code")} src={image} />
          <p className="task-help">
            {t(
              "请用另一台设备扫码并在官方页面确认。二维码过期时，请让原页面重新生成。",
              "Scan with a second device and verify on the official page. If it expires, request a fresh code on the original page.",
            )}
          </p>
        </>
      )}
      {hasInput && allowed && (
        <label>
          {kind === "phone"
            ? t("手机号", "Phone number")
            : kind === "code"
              ? t("数字验证码", "Verification code")
              : t("给智能体的答复", "Reply to the agent")}
          <input
            ref={input}
            autoComplete="off"
            spellCheck={false}
            disabled={busy}
            type={privateInput ? "password" : "text"}
            inputMode={
              kind === "code" ? "numeric" : kind === "phone" ? "tel" : "text"
            }
            maxLength={kind === "code" ? 10 : kind === "phone" ? 17 : 1000}
            aria-describedby="task-input-help"
            onChange={() => setError("")}
          />
          <small id="task-input-help" className="task-help">
            {privateInput
              ? t(
                  "仅用于这次验证，发送到本人电脑的目标输入框，不写入聊天。",
                  "Used only for this verification on your computer. This value stays out of chat.",
                )
              : t(
                  "答复会交给智能体。不要填写密码、手机号或验证码。",
                  "Your reply goes to the agent. Do not include passwords, phone numbers or verification codes.",
                )}
          </small>
        </label>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <footer>
        <button
          type="button"
          className="primary"
          disabled={busy || !allowed}
          onClick={() => void submit("submit")}
        >
          {busy
            ? t("处理中…", "Sending…")
            : kind === "file"
              ? t("确认发送文件", "Share file")
              : scan
                ? t("已扫码，继续核验", "Scanned, check sign-in")
                : privateInput
                  ? t("仅填入本次验证框", "Fill this field once")
                  : hasInput
                    ? t("提交答复", "Send reply")
                    : t("确认并继续", "Confirm and continue")}
        </button>
        {privateInput && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void submit("manual")}
          >
            {t("我已在电脑上完成", "I completed this on the computer")}
          </button>
        )}
        <button
          type="button"
          disabled={busy}
          onClick={() => void submit("cancel")}
        >
          {t("拒绝本次请求", "Decline request")}
        </button>
      </footer>
    </section>
  );
}
