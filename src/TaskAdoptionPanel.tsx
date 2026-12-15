import { useEffect, useRef, useState } from "react";
import { api } from "./api";
import { t as tr } from "./i18n";
export type AdoptionCandidate = {
  id: string;
  title: string;
  goal: string;
  state: string;
  version: number;
  agentId: string;
  fromPolicyVersion: number;
  location: { device_name: string; workspace_name: string } | null;
  checkpoint: string;
  lastOutcome: string | null;
  eligible: boolean;
  reason: string | null;
};
type Overview = {
  policyVersion: number;
  enabled: boolean;
  canManage: boolean;
  agreement: { goal: string; constraints: string; acceptance: string } | null;
  candidates: AdoptionCandidate[];
  more: boolean;
  history: {
    id: string;
    task_id: string;
    from_policy_version: number;
    to_policy_version: number;
    reason: string;
    created: number;
  }[];
};
export function TaskAdoptionPanel({ channelId }: { channelId: string }) {
  const [data, setData] = useState<Overview | null>(null),
    [selected, setSelected] = useState<AdoptionCandidate | null>(null),
    [goal, setGoal] = useState(""),
    [checkpoint, setCheckpoint] = useState(""),
    [reason, setReason] = useState(""),
    [confirmed, setConfirmed] = useState(false),
    [policyVersion, setPolicyVersion] = useState(0),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const generation = useRef(0),
    request = useRef<string | null>(null);
  async function load(current = generation.current) {
    const next = await api<Overview>(`/channels/${channelId}/task-adoptions`);
    if (current === generation.current) setData(next);
  }
  useEffect(() => {
    const current = ++generation.current;
    setData(null);
    setSelected(null);
    setError("");
    setBusy(false);
    request.current = null;
    void load(current).catch((e) => {
      if (generation.current === current) setError(e.message);
    });
    const timer = setInterval(() => void load(current).catch(() => {}), 5000);
    return () => {
      generation.current++;
      clearInterval(timer);
    };
  }, [channelId]);
  function choose(task: AdoptionCandidate) {
    setSelected(task);
    setGoal(task.goal);
    setCheckpoint(task.checkpoint);
    setReason("");
    setConfirmed(false);
    setPolicyVersion(data!.policyVersion);
    request.current = null;
    setError("");
  }
  async function adopt() {
    if (!selected || busy || !data) return;
    const current = generation.current;
    setBusy(true);
    setError("");
    request.current ??= crypto.randomUUID();
    try {
      await api(`/tasks/${selected.id}/adopt`, "POST", {
        version: selected.version,
        policyVersion,
        requestId: request.current,
        goal,
        checkpoint,
        reason,
        confirm: confirmed,
      });
      if (current === generation.current) {
        setSelected(null);
        request.current = null;
        await load(current);
      }
    } catch (e) {
      if (current === generation.current) setError((e as Error).message);
    } finally {
      if (current === generation.current) setBusy(false);
    }
  }
  const stale =
    !!selected &&
    !!data &&
    (policyVersion !== data.policyVersion ||
      !data.candidates.some(
        (t) =>
          t.id === selected.id && t.version === selected.version && t.eligible,
      ));
  return (
    <section className="plan-card">
      <h3>{tr("恢复旧约定任务")}</h3>
      <p className="quiet-note">
        {tr(
          "提高预算或修改约定不会自动恢复旧任务。核对进度和剩余目标后，可将安全停止的任务纳入当前约定；原执行位置与依赖保持不变。",
        )}
      </p>
      {error && (
        <p className="form-error" role="alert">
          {tr(error)}
        </p>
      )}
      {data && (
        <>
          <p>
            {tr("当前约定版本")} {data.policyVersion}
          </p>
          {data.agreement && (
            <details>
              <summary>{tr("核对当前目标、约束与验收")}</summary>
              <p>{data.agreement.goal}</p>
              <p>{data.agreement.constraints}</p>
              <p>{data.agreement.acceptance}</p>
            </details>
          )}
          {!data.enabled && (
            <p className="quiet-note">{tr("请先启用有效的协作约定。")}</p>
          )}
          {!selected &&
            data.candidates.map((task) => (
              <div className="plan-node" key={task.id}>
                <strong>{task.title}</strong>
                <p>
                  {tr("原约定版本")} {task.fromPolicyVersion}
                </p>
                <p className="quiet-note">
                  {task.location
                    ? `${task.location.device_name} · ${task.location.workspace_name}`
                    : tr("尚未分配执行位置")}
                </p>
                {task.reason && <p className="quiet-note">{tr(task.reason)}</p>}
                {data.canManage && (
                  <button
                    disabled={busy || !task.eligible}
                    onClick={() => choose(task)}
                  >
                    {tr("核对并恢复")}
                  </button>
                )}
              </div>
            ))}
          {!data.candidates.length && (
            <p className="quiet-note">{tr("没有待纳入当前约定的旧任务。")}</p>
          )}
          {data.more && (
            <p className="quiet-note">
              {tr("本页显示前100项旧任务；处理后刷新以查看其余任务。")}
            </p>
          )}
          {selected && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void adopt();
              }}
            >
              <h4>{selected.title}</h4>
              <label>
                {tr("核对后继续执行的目标")}
                <textarea
                  required
                  maxLength={12000}
                  value={goal}
                  disabled={busy}
                  onChange={(e) => {
                    setGoal(e.target.value);
                    request.current = null;
                  }}
                />
              </label>
              <label>
                {tr("已核对的进度与成果位置")}
                <textarea
                  required
                  maxLength={6000}
                  value={checkpoint}
                  disabled={busy}
                  onChange={(e) => {
                    setCheckpoint(e.target.value);
                    request.current = null;
                  }}
                />
              </label>
              <label>
                {tr("纳入新约定的原因")}
                <textarea
                  required
                  maxLength={1000}
                  value={reason}
                  disabled={busy}
                  onChange={(e) => {
                    setReason(e.target.value);
                    request.current = null;
                  }}
                />
              </label>
              <label className="toggle-row">
                <input
                  type="checkbox"
                  checked={confirmed}
                  disabled={busy}
                  onChange={(e) => setConfirmed(e.target.checked)}
                />
                {tr(
                  "我已核对新版约定和已有进度；这不是对成果已通过验收的证明。",
                )}
              </label>
              {stale && (
                <p className="form-error">
                  {tr("任务或约定已变化，请重新选择并核对。")}
                </p>
              )}
              <div className="task-actions">
                <button
                  type="submit"
                  className="primary"
                  disabled={busy || !confirmed || stale}
                >
                  {tr("纳入当前约定并重新排队")}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setSelected(null)}
                >
                  {tr("取消")}
                </button>
              </div>
            </form>
          )}
          {!!data.history.length && (
            <details>
              <summary>{tr("旧任务恢复记录")}</summary>
              {data.history.map((entry) => (
                <p key={entry.id}>
                  {entry.from_policy_version} → {entry.to_policy_version} ·{" "}
                  {entry.reason} · {new Date(entry.created).toLocaleString()}
                </p>
              ))}
            </details>
          )}
        </>
      )}
    </section>
  );
}
