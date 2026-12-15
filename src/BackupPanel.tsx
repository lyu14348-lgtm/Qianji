import { HelpButton } from "./HelpButton";
import {
  CaretLeft,
  CaretRight,
  Cloud,
  Desktop,
  ShieldCheck,
  ClockCounterClockwise,
} from "@phosphor-icons/react";
import { useEffect, useRef, useState } from "react";
import { api } from "./api";
import { t as tr } from "./i18n";
export type BackupJob = {
  id: string;
  created: number;
  state: string;
  sha256: string | null;
  bytes: number;
  keyId: string | null;
  fileCount: number;
  error: string | null;
  confirmed: number;
  deliveries: {
    target: string;
    state: string;
    attempts: number;
    verified: number;
    error: string | null;
  }[];
};
export type BackupState = {
  configured: boolean;
  keyId: string | null;
  version: number;
  enabled: boolean;
  familyDeviceId: string | null;
  cloudConfigured: boolean;
  cloudEnabled: boolean;
  cloudExtraCostAllowed: boolean;
  nextDue: number;
  maxBytes: number;
  busy: boolean;
  devices: { id: string; name: string; platform: string; last_seen: number }[];
  jobs: BackupJob[];
  notices: { id: string; code: string; isRead: number }[];
};
type Draft = {
  version: number;
  enabled: boolean;
  familyDeviceId: string | null;
  cloudEnabled: boolean;
  cloudExtraCostAllowed: boolean;
};
function draft(s: BackupState): Draft {
  return {
    version: s.version,
    enabled: s.enabled,
    familyDeviceId: s.familyDeviceId,
    cloudEnabled: s.cloudEnabled,
    cloudExtraCostAllowed: s.cloudExtraCostAllowed,
  };
}
const labels: Record<string, string> = {
  queued: "等待备份",
  snapshotting: "正在加密备份",
  ready: "等待异地副本",
  confirmed: "异地副本已校验",
  failed: "备份失败",
  copying: "正在传输",
  verified: "已校验",
  pruned: "已按保留规则清理",
};
export function BackupPanel() {
  const [state, setState] = useState<BackupState | null>(null),
    [form, setForm] = useState<Draft | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [view, setView] = useState("overview");
  const active = useRef(true);
  async function load(reset = false) {
    const next = await api<BackupState>("/backups");
    if (active.current) {
      setState(next);
      setForm((old) => (reset || !old ? draft(next) : old));
    }
  }
  useEffect(() => {
    active.current = true;
    void load().catch((e) => setError(e.message));
    const timer = setInterval(() => void load().catch(() => {}), 5000);
    return () => {
      active.current = false;
      clearInterval(timer);
    };
  }, []);
  async function act(job: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await job();
    } catch (e) {
      if (active.current) setError((e as Error).message);
    } finally {
      if (active.current) setBusy(false);
    }
  }
  function receipt(job: BackupJob) {
    const url = URL.createObjectURL(
        new Blob(
          [
            JSON.stringify(
              {
                revision: 1,
                id: job.id,
                keyId: job.keyId,
                sha256: job.sha256,
                bytes: job.bytes,
                confirmed: job.confirmed,
              },
              null,
              2,
            ),
          ],
          { type: "application/json" },
        ),
      ),
      link = document.createElement("a");
    link.href = url;
    link.download = job.id + ".receipt.json";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  const titles: Record<string, string> = {
    overview: "备份与恢复",
    computer: "接收电脑",
    cloud: "云端备用",
    history: "备份记录",
    recovery: "恢复与密钥",
  };
  const save = () =>
    void act(async () => {
      if (!form) return;
      const next = await api<BackupState>("/backups", "PUT", {
        ...form,
        costConfirmation: form.cloudExtraCostAllowed
          ? "AUTHORIZE_CLOUD_BACKUP_COST"
          : undefined,
      });
      setState(next);
      setForm(draft(next));
    });
  const navigation = (id: string, Icon: typeof Desktop, value: string) => (
    <button type="button" className="settings-row" onClick={() => setView(id)}>
      <Icon size={22} />
      <span>
        <strong>{tr(titles[id])}</strong>
      </span>
      <small>{tr(value)}</small>
      <CaretRight size={16} />
    </button>
  );
  return (
    <section className="settings-panel backup-panel">
      {view !== "overview" && (
        <div className="child-page-header">
          <button
            type="button"
            className="icon-button"
            aria-label={tr("返回备份概览")}
            onClick={() => setView("overview")}
          >
            <CaretLeft size={21} />
          </button>
          <h3>{tr(titles[view])}</h3>
        </div>
      )}
      {error && (
        <p role="alert" className="form-error">
          {tr(error)}
        </p>
      )}
      {!state || !form ? (
        <p role="status" className="empty-copy">
          {tr("正在载入…")}
        </p>
      ) : (
        <>
          {state.version !== form.version && (
            <div className="form-error" role="alert">
              {tr("备份设置已在其他设备更新，请重新载入。")}
              <button
                type="button"
                className="secondary"
                onClick={() => void act(() => load(true))}
              >
                {tr("重新载入")}
              </button>
            </div>
          )}
          {view === "overview" && (
            <>
              <div className="settings-hero">
                <span className="settings-hero-icon">
                  <ShieldCheck size={30} />
                </span>
                <div>
                  <h3>
                    {tr(state.enabled ? "每日备份已开启" : "备份尚未开启")}
                  </h3>
                  <p>
                    {tr(
                      state.configured
                        ? "家庭电脑优先，云端备用"
                        : "先准备恢复密钥，再开启备份",
                    )}
                  </p>
                </div>
              </div>
              <div className="settings-group">
                <label className="toggle-row">
                  <span>
                    <strong>{tr("启用每日加密备份")}</strong>
                    <small>{tr("每天新加坡时间 03:00")}</small>
                  </span>
                  <input
                    type="checkbox"
                    checked={form.enabled}
                    disabled={busy || !state.configured}
                    onChange={(e) =>
                      setForm({ ...form, enabled: e.target.checked })
                    }
                  />
                </label>
              </div>
              <div className="settings-group">
                {navigation(
                  "computer",
                  Desktop,
                  state.devices.find((d) => d.id === form.familyDeviceId)
                    ?.name || "尚未选择",
                )}
                {navigation(
                  "cloud",
                  Cloud,
                  form.cloudEnabled ? "已开启" : "已关闭",
                )}
                {navigation(
                  "history",
                  ClockCounterClockwise,
                  String(state.jobs.length),
                )}
                {navigation(
                  "recovery",
                  ShieldCheck,
                  state.configured ? "已配置" : "待配置",
                )}
              </div>
              <button
                type="button"
                className="primary full-button"
                disabled={busy || state.version !== form.version}
                onClick={save}
              >
                {tr("保存备份设置")}
              </button>
              <button
                type="button"
                className="secondary full-button"
                disabled={busy || !state.enabled || state.busy}
                onClick={() =>
                  void act(async () => {
                    await api("/backups/create", "POST", {
                      version: state.version,
                    });
                    await load();
                  })
                }
              >
                {tr("立即备份")}
              </button>
              <HelpButton title="备份规则说明">
                <p>
                  {tr(
                    "家庭电脑优先；不可用时才使用已授权的云端备用。备份只在异地副本回读校验后标记成功。",
                  )}
                </p>
                <p>
                  {tr(
                    "每天新加坡时间03:00备份；每个目标保留最近7个日备份和4个周备份。未校验的唯一副本不会自动清理。",
                  )}
                </p>
              </HelpButton>
            </>
          )}
          {view === "computer" && (
            <>
              <p className="subtle">{tr("选择一台你拥有并已配对的电脑")}</p>
              <label className="field-label">
                {tr("优先接收备份的电脑")}
                <select
                  value={form.familyDeviceId || ""}
                  disabled={busy}
                  onChange={(e) =>
                    setForm({ ...form, familyDeviceId: e.target.value || null })
                  }
                >
                  <option value="">{tr("尚未选择")}</option>
                  {state.devices.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
                </select>
              </label>
              {!state.devices.length && (
                <div className="settings-empty">
                  <Desktop size={32} />
                  <p>{tr("暂无可用电脑，请先在电脑端完成配对")}</p>
                </div>
              )}
              <HelpButton title="如何准备接收电脑">
                <p>
                  {tr(
                    "接收电脑还需由其所有人在本机启用备份接收；手机用于配置和查看，不接收整个平台备份。",
                  )}
                </p>
              </HelpButton>
            </>
          )}
          {view === "cloud" && (
            <>
              <div className="settings-group">
                <label className="toggle-row">
                  <span>
                    <strong>{tr("允许已配置的云端备用")}</strong>
                  </span>
                  <input
                    type="checkbox"
                    checked={form.cloudEnabled}
                    disabled={busy || !state.cloudConfigured}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        cloudEnabled: e.target.checked,
                        cloudExtraCostAllowed: e.target.checked
                          ? form.cloudExtraCostAllowed
                          : false,
                      })
                    }
                  />
                </label>
                {form.cloudEnabled && (
                  <label className="toggle-row">
                    <span>
                      <strong>{tr("允许此云端目标的存储与传输费用")}</strong>
                    </span>
                    <input
                      type="checkbox"
                      checked={form.cloudExtraCostAllowed}
                      disabled={busy}
                      onChange={(e) =>
                        setForm({
                          ...form,
                          cloudExtraCostAllowed: e.target.checked,
                        })
                      }
                    />
                  </label>
                )}
              </div>
              {!state.cloudConfigured && (
                <p className="subtle">{tr("管理员尚未配置云端目标")}</p>
              )}
              <HelpButton title="费用说明">
                <p>
                  {tr(
                    "费用授权默认关闭。云服务可能按存储、请求和流量收费；改变云端目标后需要重新确认。",
                  )}
                </p>
              </HelpButton>
            </>
          )}
          {["computer", "cloud"].includes(view) && (
            <button
              type="button"
              className="primary full-button"
              disabled={busy || state.version !== form.version}
              onClick={save}
            >
              {tr("保存设置")}
            </button>
          )}
          {view === "history" && (
            <>
              {!state.jobs.length && (
                <div className="settings-empty">
                  <ClockCounterClockwise size={36} />
                  <h3>{tr("还没有备份记录")}</h3>
                  <p>{tr("开启备份后，可在这里查看进度与校验结果。")}</p>
                </div>
              )}
              {state.jobs.map((job) => (
                <details className="backup-record" key={job.id}>
                  <summary>
                    <strong>{tr(labels[job.state] || "等待备份")}</strong>
                    <small>{new Date(job.created).toLocaleString()}</small>
                  </summary>
                  <p>
                    {job.fileCount} {tr("个文件")} ·{" "}
                    {(job.bytes / 1048576).toFixed(1)} MB
                  </p>
                  {job.deliveries.map((d) => (
                    <p key={d.target}>
                      {tr(d.target === "family" ? "接收电脑" : "云端备用")} ·{" "}
                      {tr(labels[d.state] || "等待备份")}
                    </p>
                  ))}
                  {job.error && <p className="form-error">{job.error}</p>}
                  <code className="digest">SHA256 {job.sha256}</code>
                  <button
                    type="button"
                    className="secondary full-button"
                    disabled={!job.confirmed}
                    onClick={() => receipt(job)}
                  >
                    {tr("保存恢复校验单")}
                  </button>
                </details>
              ))}
            </>
          )}
          {view === "recovery" && (
            <>
              <div className="settings-hero">
                <ShieldCheck size={28} />
                <div>
                  <h3>
                    {tr(state.configured ? "恢复密钥已配置" : "恢复密钥待配置")}
                  </h3>
                  <p>{state.keyId?.slice(0, 16) || tr("只向服务器提供公钥")}</p>
                </div>
              </div>
              <HelpButton title="恢复密钥说明">
                <p>
                  {tr(
                    "先在本机生成恢复密钥，将公钥交给部署管理员。私钥和恢复密码请分别离线保管。",
                  )}
                </p>
              </HelpButton>
              <HelpButton title="如何恢复数据">
                <p>
                  {tr(
                    "恢复仅由管理员在本机执行：核对可信校验单，停止旧控制服务，恢复到新目录。旧会话和设备授权不会自动恢复。",
                  )}
                </p>
              </HelpButton>
            </>
          )}
          {state.notices.some((n) => !n.isRead) && (
            <div className="settings-notice">
              <strong>{tr("备份提醒")}</strong>
              <p>{tr("备份尚需处理，请核对接收电脑、云端授权和最近记录。")}</p>
              <HelpButton title="查看提醒">
                {state.notices
                  .filter((n) => !n.isRead)
                  .map((n) => (
                    <p key={n.id}>{n.code}</p>
                  ))}
              </HelpButton>
              <button
                type="button"
                className="secondary"
                disabled={busy}
                onClick={() =>
                  void act(async () => {
                    await api("/backups/notices/read", "POST", {});
                    await load();
                  })
                }
              >
                {tr("标为已读")}
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
