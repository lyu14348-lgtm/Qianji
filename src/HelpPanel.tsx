import { useEffect, useState } from "react";
import { api } from "./api";
import { t as tr } from "./i18n";
import type { Member } from "./types";
type Help = {
  id: string;
  question: string;
  checkpoint: string;
  acceptance: string;
  state: string;
  phase: string;
  version: number;
  modelLevel: number;
  jobs: { id: string; agent_id: string; state: string }[];
};
const states: Record<string, string> = {
  awaiting_stop: "等待原端停止",
  consulting: "群内讨论中",
  reviewing: "负责成员正在核对",
  human: "等待你处理",
  resolved: "建议核对结束",
  handed_off: "已交接",
  paused: "已暂停",
  cancelled: "已取消",
};
export function HelpPanel({
  channelId,
  members,
  canManage,
  handoffAgents,
}: {
  channelId: string;
  members: Member[];
  canManage: boolean;
  handoffAgents: string[];
}) {
  const [items, setItems] = useState<Help[]>([]),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [reasons, setReasons] = useState<Record<string, string>>({}),
    [targets, setTargets] = useState<Record<string, string>>({});
  const url = `/channels/${channelId}/help`;
  useEffect(() => {
    let active = true;
    setItems([]);
    setReasons({});
    setTargets({});
    setError("");
    const load = () =>
      api<Help[]>(url)
        .then((value) => {
          if (active) setItems(value);
        })
        .catch((error) => {
          if (active) setError(error.message);
        });
    void load();
    const timer = setInterval(() => void load(), 5000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [channelId]);
  async function decide(item: Help, action: string) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await api(`/help/${item.id}`, "PATCH", {
        version: item.version,
        action,
        reason: reasons[item.id] || "",
        agentId: targets[item.id],
      });
      setItems(await api<Help[]>(url));
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setBusy(false);
    }
  }
  if (!items.length && !error) return null;
  return (
    <section className="public-help-panel">
      <h4>{tr("群内求助与交接")}</h4>
      <p className="quiet-note">
        {tr(
          "问题、建议、尝试结果和交接原因均公开保留；解决求助不等于项目已经验收。",
        )}
      </p>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {items.map((item) => (
        <details
          className="plan-card"
          key={item.id}
          open={item.state === "human"}
        >
          <summary>
            {item.question} · {tr(states[item.state] || item.state)}
          </summary>
          <p className="help-checkpoint">{item.checkpoint}</p>
          <p className="quiet-note">
            {tr("希望核对")}: {item.acceptance}
          </p>
          {!!item.jobs.length && (
            <ul>
              {item.jobs.map((job) => (
                <li key={job.id}>
                  {members.find((member) => member.id === job.agent_id)?.name ||
                    tr("已离开的成员")}{" "}
                  · {job.state}
                </li>
              ))}
            </ul>
          )}
          {canManage && item.state === "human" && (
            <div className="help-decision">
              <label>
                {tr("决定与原因")}
                <textarea
                  maxLength={2000}
                  value={reasons[item.id] || ""}
                  onChange={(event) =>
                    setReasons({ ...reasons, [item.id]: event.target.value })
                  }
                />
              </label>
              <div className="task-actions">
                <button
                  disabled={busy || !reasons[item.id]?.trim()}
                  onClick={() => void decide(item, "retry")}
                >
                  {tr("继续原任务")}
                </button>
                <button
                  disabled={busy || !reasons[item.id]?.trim()}
                  onClick={() => void decide(item, "pause")}
                >
                  {tr("暂停")}
                </button>
                <button
                  disabled={busy || !reasons[item.id]?.trim()}
                  onClick={() => void decide(item, "cancel")}
                >
                  {tr("取消任务")}
                </button>
              </div>
              {!!handoffAgents.length && (
                <>
                  <label>
                    {tr("预授权接替成员")}
                    <select
                      value={targets[item.id] || ""}
                      onChange={(event) =>
                        setTargets({
                          ...targets,
                          [item.id]: event.target.value,
                        })
                      }
                    >
                      <option value="">{tr("选择接替成员")}</option>
                      {members
                        .filter((member) => handoffAgents.includes(member.id))
                        .map((member) => (
                          <option key={member.id} value={member.id}>
                            {member.name}
                          </option>
                        ))}
                    </select>
                  </label>
                  <button
                    disabled={
                      busy || !reasons[item.id]?.trim() || !targets[item.id]
                    }
                    onClick={() => void decide(item, "handoff")}
                  >
                    {tr("在原工作区交接")}
                  </button>
                </>
              )}
            </div>
          )}
        </details>
      ))}
    </section>
  );
}
