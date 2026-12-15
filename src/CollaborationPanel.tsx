import { useEffect, useState } from "react";
import { t as tr } from "./i18n";
import { api } from "./api";
import type { Member } from "./types";
import type { AgentProfile } from "./control-types";
import "./collaboration.css";
import { HelpPanel } from "./HelpPanel";
import { TaskAdoptionPanel } from "./TaskAdoptionPanel";
type Agreement = {
  version: number;
  enabled: boolean;
  canManage: boolean;
  supported: boolean;
  usage: { tasks: number; turns: number };
  value: {
    coordinatorId: string;
    goal: string;
    constraints: string;
    acceptance: string;
    allowedAgents: string[];
    modelOrder: Record<string, string[]>;
    autoApplyPlans: boolean;
    reactive: boolean;
    maxTasks: number;
    maxTurns: number;
    maxRounds: number;
    maxMinutes: number;
    allowModelEscalation: boolean;
    autoHandoff: boolean;
    handoffAgents: string[];
    helpTimeoutMinutes: number;
  };
};
type Plan = {
  id: string;
  state: string;
  version: number;
  payload: {
    summary: string;
    nodes: {
      key: string;
      title: string;
      goal: string;
      acceptance: string;
      agentId: string;
      dependsOn: string[];
    }[];
  };
};
export function CollaborationPanel({
  channelId,
  members,
}: {
  channelId: string;
  members: Member[];
}) {
  const [agreement, setAgreement] = useState<Agreement | null>(null),
    [value, setValue] = useState<Agreement["value"] | null>(null),
    [enabled, setEnabled] = useState(false),
    [editing, setEditing] = useState(false),
    [plans, setPlans] = useState<Plan[]>([]),
    [profiles, setProfiles] = useState<AgentProfile[]>([]),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const agents = members.filter((m) => m.kind === "agent");
  const plansUrl = `/channels/${channelId}/plans`,
    agreementUrl = `/channels/${channelId}/automation`;
  useEffect(() => {
    let active = true;
    setAgreement(null);
    setValue(null);
    setPlans([]);
    setEditing(false);
    setError("");
    Promise.all([
      api<Agreement>(agreementUrl),
      api<Plan[]>(plansUrl),
      api<AgentProfile[]>("/agent-profiles"),
    ])
      .then(([a, p, profiles]) => {
        if (!active) return;
        setAgreement(a);
        setEnabled(a.enabled);
        setPlans(p);
        setProfiles(profiles);
        setValue(
          a.version
            ? a.value
            : {
                ...a.value,
                coordinatorId: agents[0]?.id || "",
                allowedAgents: agents.map((m) => m.id),
              },
        );
      })
      .catch((e) => {
        if (active) setError(e.message);
      });
    const timer = setInterval(
      () =>
        api<Plan[]>(plansUrl)
          .then((p) => {
            if (active) setPlans(p);
          })
          .catch(() => {}),
      5000,
    );
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [channelId]);
  async function save() {
    if (!agreement || !value) return;
    setBusy(true);
    setError("");
    try {
      const updated = await api<Agreement>(agreementUrl, "PUT", {
        version: agreement.version,
        enabled,
        value,
      });
      setAgreement(updated);
      setValue(updated.value);
      setEditing(false);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function decide(plan: Plan, action: string) {
    setBusy(true);
    setError("");
    try {
      await api(`/plans/${plan.id}`, "PATCH", {
        version: plan.version,
        action,
      });
      setPlans(await api<Plan[]>(plansUrl));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  if (agreement?.supported === false) return null;
  return (
    <section className="collaboration-panel">
      <div className="section-heading">
        <h3>{tr("群内协作")}</h3>
        {agreement && (
          <small>{agreement.enabled ? tr("已开启") : tr("暂未开启")}</small>
        )}
      </div>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {agreement && value && (
        <>
          <p className="subtle">
            {agreement.value.goal ||
              tr("先约定目标、参与成员和边界，再让智能体在群里讨论分工。")}
          </p>
          <p className="quiet-note">
            {tr("任务")}: {agreement.usage.tasks}/{value.maxTasks} ·{" "}
            {tr("内部调用预算")}: {agreement.usage.turns}/{value.maxTurns}
          </p>
          <p className="quiet-note">
            {tr("包含已预留或已启动的尝试，不代表会员实际消耗。")}
          </p>
          {agreement.canManage && (
            <button
              className="text-button"
              type="button"
              onClick={() => setEditing(!editing)}
            >
              {editing ? tr("收起设置") : tr("设置协作约定")}
            </button>
          )}
          {editing && agreement.canManage && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void save();
              }}
            >
              <label className="toggle-row">
                <span>{tr("允许在约定范围内自动协作")}</span>
                <input
                  type="checkbox"
                  checked={enabled}
                  disabled={busy}
                  onChange={(e) => setEnabled(e.target.checked)}
                />
              </label>
              <label>
                {tr("项目目标")}
                <textarea
                  required={enabled}
                  maxLength={4000}
                  value={value.goal}
                  onChange={(e) => setValue({ ...value, goal: e.target.value })}
                />
              </label>
              <label>
                {tr("约束与禁止事项")}
                <textarea
                  maxLength={4000}
                  value={value.constraints}
                  onChange={(e) =>
                    setValue({ ...value, constraints: e.target.value })
                  }
                />
              </label>
              <label>
                {tr("成果验收要求")}
                <textarea
                  maxLength={4000}
                  value={value.acceptance}
                  onChange={(e) =>
                    setValue({ ...value, acceptance: e.target.value })
                  }
                />
              </label>
              <p className="quiet-note">
                {tr(
                  "目标、约束与验收合计最多6000字；设备权限和额外付费开关另行校验。",
                )}
              </p>
              <label>
                {tr("协调成员")}
                <select
                  required
                  value={value.coordinatorId}
                  onChange={(e) =>
                    setValue({
                      ...value,
                      coordinatorId: e.target.value,
                      allowedAgents: [
                        ...new Set([...value.allowedAgents, e.target.value]),
                      ],
                    })
                  }
                >
                  {agents.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
                </select>
              </label>
              <fieldset>
                <legend>{tr("参与成员")}</legend>
                {agents.map((m) => (
                  <label className="toggle-row" key={m.id}>
                    <span>
                      {m.name}
                      <small>{m.role}</small>
                    </span>
                    <input
                      type="checkbox"
                      checked={value.allowedAgents.includes(m.id)}
                      disabled={m.id === value.coordinatorId}
                      onChange={(e) => {
                        const ids = e.target.checked
                          ? [...value.allowedAgents, m.id]
                          : value.allowedAgents.filter((id) => id !== m.id);
                        setValue({
                          ...value,
                          allowedAgents: ids,
                          handoffAgents: value.handoffAgents.filter((id) =>
                            ids.includes(id),
                          ),
                          modelOrder: Object.fromEntries(
                            Object.entries(value.modelOrder).filter(([id]) =>
                              ids.includes(id),
                            ),
                          ),
                        });
                      }}
                    />
                  </label>
                ))}
              </fieldset>
              <label className="toggle-row">
                <span>{tr("协调成员的计划可自动生成任务")}</span>
                <input
                  type="checkbox"
                  checked={value.autoApplyPlans}
                  onChange={(e) =>
                    setValue({ ...value, autoApplyPlans: e.target.checked })
                  }
                />
              </label>
              <label className="toggle-row">
                <span>{tr("未指定接收人的消息由协调成员回应")}</span>
                <input
                  type="checkbox"
                  checked={value.reactive}
                  onChange={(e) =>
                    setValue({ ...value, reactive: e.target.checked })
                  }
                />
              </label>
              <details>
                <summary>{tr("模型范围与调用限制")}</summary>
                <label className="toggle-row">
                  <span>{tr("先公开求助，仍未解决时按顺序升级模型")}</span>
                  <input
                    type="checkbox"
                    checked={value.allowModelEscalation}
                    onChange={(e) =>
                      setValue({
                        ...value,
                        allowModelEscalation: e.target.checked,
                      })
                    }
                  />
                </label>
                {agents
                  .filter((m) => value.allowedAgents.includes(m.id))
                  .map((m) => {
                    const available = [
                      ...new Map(
                        profiles
                          .find((p) => p.agentId === m.id)
                          ?.snapshots.filter((s) => !s.stale)
                          .flatMap((s) => s.models)
                          .map((model) => [model.id, model]) || [],
                      ).values(),
                    ];
                    const selected = value.modelOrder[m.id] || [];
                    return (
                      <div key={m.id}>
                        <label>
                          {m.name}
                          <select
                            value={selected[0] || ""}
                            onChange={(e) =>
                              setValue({
                                ...value,
                                modelOrder: {
                                  ...value.modelOrder,
                                  [m.id]: e.target.value
                                    ? [e.target.value]
                                    : [],
                                },
                              })
                            }
                          >
                            <option value="">{tr("仅使用厂商默认模型")}</option>
                            {selected[0] &&
                              !available.some(
                                (model) => model.id === selected[0],
                              ) && (
                                <option value={selected[0]}>
                                  {selected[0]}
                                </option>
                              )}
                            {available.map((model) => (
                              <option key={model.id} value={model.id}>
                                {model.name}
                              </option>
                            ))}
                          </select>
                        </label>
                        {value.allowModelEscalation && selected[0] && (
                          <label>
                            {tr("升级模型顺序（每行一个模型标识）")}
                            <textarea
                              maxLength={4000}
                              value={selected.slice(1).join("\n")}
                              onChange={(e) =>
                                setValue({
                                  ...value,
                                  modelOrder: {
                                    ...value.modelOrder,
                                    [m.id]: [
                                      selected[0],
                                      ...e.target.value
                                        .split("\n")
                                        .map((id) => id.trim())
                                        .filter(
                                          (id) => id && id !== selected[0],
                                        ),
                                    ],
                                  },
                                })
                              }
                            />
                          </label>
                        )}
                      </div>
                    );
                  })}
                <p className="quiet-note">
                  {tr(
                    "这里只读取已保存的模型目录；不会为了打开设置调用模型。切换到更强模型需另外遵守公开求助流程。",
                  )}
                </p>
                <div className="policy-limits">
                  {(
                    [
                      ["maxTasks", "任务上限", 200],
                      ["maxTurns", "模型调用上限", 200],
                      ["maxRounds", "讨论轮次（含首次回应）", 6],
                      ["maxMinutes", "有效分钟", 1440],
                      ["helpTimeoutMinutes", "求助等待分钟", 60],
                    ] as const
                  ).map(([key, label, max]) => (
                    <label key={key}>
                      {tr(label)}
                      <input
                        type="number"
                        min={1}
                        max={max}
                        required
                        value={value[key]}
                        onChange={(e) =>
                          setValue({ ...value, [key]: Number(e.target.value) })
                        }
                      />
                    </label>
                  ))}
                </div>
              </details>
              <details>
                <summary>{tr("求助后的接替安排")}</summary>
                <p className="quiet-note">
                  {tr(
                    "仅选择你允许接替的成员；交接保留原电脑和工作区，重新核对账号、额度和权限。",
                  )}
                </p>
                {agents
                  .filter((m) => value.allowedAgents.includes(m.id))
                  .map((m) => (
                    <label className="toggle-row" key={m.id}>
                      <span>{m.name}</span>
                      <input
                        type="checkbox"
                        checked={value.handoffAgents.includes(m.id)}
                        onChange={(e) =>
                          setValue({
                            ...value,
                            handoffAgents: e.target.checked
                              ? [...value.handoffAgents, m.id]
                              : value.handoffAgents.filter((id) => id !== m.id),
                          })
                        }
                      />
                    </label>
                  ))}
                <label className="toggle-row">
                  <span>{tr("需要接替时自动尝试预授权成员")}</span>
                  <input
                    type="checkbox"
                    checked={value.autoHandoff}
                    onChange={(e) =>
                      setValue({ ...value, autoHandoff: e.target.checked })
                    }
                  />
                </label>
              </details>
              <p className="quiet-note">
                {tr(
                  "修改约定会停止旧约定的自动推进，活动任务须等待原端停止确认。",
                )}
              </p>
              <button
                className="primary full"
                disabled={busy || !value.allowedAgents.length}
              >
                {tr("保存协作约定")}
              </button>
            </form>
          )}
          {plans.map((plan) => (
            <details className="plan-card" key={plan.id}>
              <summary>
                {plan.payload.summary} ·{" "}
                {tr(
                  (
                    {
                      proposed: "待确认",
                      applied: "已生成任务",
                      rejected: "已退回",
                    } as Record<string, string>
                  )[plan.state] || plan.state,
                )}
              </summary>
              {plan.payload.nodes.map((node) => (
                <div className="plan-node" key={node.key}>
                  <strong>{node.title}</strong>
                  <small>
                    {members.find((m) => m.id === node.agentId)?.name ||
                      tr("已离开的成员")}
                  </small>
                  <p>{node.goal}</p>
                  <p>
                    {tr("验收")}: {node.acceptance}
                  </p>
                  {!!node.dependsOn.length && (
                    <p className="quiet-note">
                      {tr("等待前置任务")}:{" "}
                      {node.dependsOn
                        .map(
                          (key) =>
                            plan.payload.nodes.find((n) => n.key === key)
                              ?.title || key,
                        )
                        .join(", ")}
                    </p>
                  )}
                </div>
              ))}
              {plan.state === "proposed" && agreement.canManage && (
                <div className="task-actions">
                  <button disabled={busy} onClick={() => decide(plan, "apply")}>
                    {tr("采用计划")}
                  </button>
                  <button
                    disabled={busy}
                    onClick={() => decide(plan, "reject")}
                  >
                    {tr("退回讨论")}
                  </button>
                </div>
              )}
            </details>
          ))}
          <HelpPanel
            channelId={channelId}
            members={members}
            canManage={agreement.canManage}
            handoffAgents={agreement.value.handoffAgents}
          />
          <TaskAdoptionPanel key={channelId} channelId={channelId} />
        </>
      )}
    </section>
  );
}
