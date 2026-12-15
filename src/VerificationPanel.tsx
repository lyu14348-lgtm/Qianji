import { useEffect, useRef, useState } from "react";
import { api } from "./api";
import { t as tr } from "./i18n";
export type VerificationProfile = {
  id: string;
  name: string;
  profileHash: string;
  revision: number;
  sources: string[];
  checks: { id: string; name: string; kind: string }[];
  timeoutMs: number;
  maxBytes: number;
  maxFiles: number;
};
export type VerificationWorkspace = {
  workspaceId: string;
  workspaceName: string;
  deviceId: string;
  ownerId: string;
  canManage: boolean;
  version: number;
  enabled: boolean;
  autoAccept: boolean;
  profile: VerificationProfile | null;
};
export type VerificationEvidence = {
  id: string;
  state: string;
  profile: VerificationProfile;
  autoAccept: boolean;
  deviceName: string;
  receipt: {
    subjectHash: string | null;
    fileCount: number;
    checks: {
      id: string;
      kind: string;
      status: string;
      exitCode: number | null;
    }[];
    error: string | null;
  } | null;
};
const names: Record<string, string> = {
  pending: "等待工作回合结束",
  running: "独立核验中",
  passed: "指定检查已通过",
  failed: "指定检查未通过",
  unavailable: "核验条件不满足",
  aborted: "核验已停止",
  unknown: "核验状态待核实",
  invalid: "核验结果无效",
  stale: "核验授权已更新",
};
export function VerificationEvidenceView({
  value,
}: {
  value: VerificationEvidence;
}) {
  return (
    <details className="plan-node">
      <summary>
        {tr(names[value.state] || "等待核验")} · {value.profile.name}
      </summary>
      <p className="quiet-note">{value.deviceName}</p>
      {value.receipt?.checks.map((check) => (
        <p key={check.id}>
          {value.profile.checks.find((item) => item.id === check.id)?.name ||
            check.id}{" "}
          · {tr(check.status === "passed" ? "已通过" : "未通过")}
        </p>
      ))}
      {value.receipt?.subjectHash && (
        <p className="quiet-note">
          {tr("成果版本")} {value.receipt.subjectHash.slice(0, 16)} ·{" "}
          {value.receipt.fileCount} {tr("个文件")}
        </p>
      )}
      <p className="quiet-note">
        {tr(
          value.autoAccept
            ? "仅按预先授权采用指定检查结果，不代表整个项目已验收。"
            : "自动核验不代替人类确认，本次结果保留人工核对入口。",
        )}
      </p>
    </details>
  );
}
export function VerificationPanel({ channelId }: { channelId: string }) {
  const [items, setItems] = useState<VerificationWorkspace[]>([]),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const generation = useRef(0);
  async function load(current = generation.current) {
    const next = await api<VerificationWorkspace[]>(
      `/channels/${channelId}/verification`,
    );
    if (current === generation.current) setItems(next);
  }
  useEffect(() => {
    const current = ++generation.current;
    setItems([]);
    setError("");
    setBusy(false);
    void load(current).catch((e) => {
      if (current === generation.current) setError(e.message);
    });
    const timer = setInterval(() => void load(current).catch(() => {}), 5000);
    return () => {
      generation.current++;
      clearInterval(timer);
    };
  }, [channelId]);
  async function save(
    item: VerificationWorkspace,
    enabled: boolean,
    autoAccept: boolean,
  ) {
    if (busy || !item.profile) return;
    const current = generation.current;
    setBusy(true);
    setError("");
    try {
      await api(`/workspaces/${item.workspaceId}/verification`, "PUT", {
        version: item.version,
        profileHash: item.profile.profileHash,
        enabled,
        autoAccept,
      });
      await load(current);
    } catch (e) {
      if (current === generation.current) setError((e as Error).message);
    } finally {
      if (current === generation.current) setBusy(false);
    }
  }
  return (
    <section className="plan-card">
      <h3>{tr("自动成果核验")}</h3>
      <p className="quiet-note">
        {tr(
          "由电脑所有人在本机登记固定检查；模型不能自行填写检查命令或宣布通过。",
        )}
      </p>
      {error && (
        <p role="alert" className="form-error">
          {tr(error)}
        </p>
      )}
      {items.map((item) => (
        <details key={item.workspaceId}>
          <summary>
            {item.workspaceName} ·{" "}
            {item.profile?.name || tr("尚未登记检查方案")}
          </summary>
          {item.profile ? (
            <>
              <p className="quiet-note">
                {tr("这些检查在独立成果快照上执行，原始输出保留在执行电脑。")}
              </p>
              {item.profile.checks.map((check) => (
                <p key={check.id}>{check.name}</p>
              ))}
              <label className="toggle-row">
                <span>{tr("启用自动核验")}</span>
                <input
                  type="checkbox"
                  checked={item.enabled}
                  disabled={busy || !item.canManage}
                  onChange={(e) =>
                    void save(item, e.target.checked, item.autoAccept)
                  }
                />
              </label>
              <label className="toggle-row">
                <span>{tr("通过指定检查后自动放行此任务")}</span>
                <input
                  type="checkbox"
                  checked={item.autoAccept}
                  disabled={busy || !item.canManage || !item.enabled}
                  onChange={(e) =>
                    void save(item, item.enabled, e.target.checked)
                  }
                />
              </label>
            </>
          ) : (
            <p className="quiet-note">
              {tr("请先在这台电脑的本机执行端登记可信核验配置，再到这里启用。")}
            </p>
          )}
          {!item.canManage && (
            <p className="quiet-note">
              {tr("只有这台电脑的所有人可以更改核验授权。")}
            </p>
          )}
        </details>
      ))}
      {!items.length && (
        <p className="quiet-note">{tr("连接项目工作区后可配置自动核验。")}</p>
      )}
      <details>
        <summary>{tr("本机配置方法")}</summary>
        <p className="quiet-note">
          {tr(
            "电脑所有人准备核验配置文件，登记固定程序和可信脚本摘要。该命令只登记配置，不运行项目检查。",
          )}
        </p>
        <code>npm run runner:verification</code>
      </details>
    </section>
  );
}
