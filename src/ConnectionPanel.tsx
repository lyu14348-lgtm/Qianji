import { useEffect, useState } from "react";
import {
  CheckCircle,
  CloudArrowUp,
  ArrowClockwise,
  CaretRight,
} from "@phosphor-icons/react";
import { t as tr } from "./i18n";
import { api } from "./api";
import "./sync.css";
export function ConnectionPanel() {
  const [state, setState] = useState<"checking" | "ready" | "error">(
      "checking",
    ),
    [checked, setChecked] = useState(""),
    [advanced, setAdvanced] = useState(false),
    [url, setUrl] = useState(""),
    [message, setMessage] = useState("");
  async function check() {
    setState("checking");
    try {
      await api("/state");
      setChecked(new Date().toLocaleTimeString());
      setState("ready");
    } catch {
      setState("error");
    }
  }
  useEffect(() => {
    void check();
    const timer = setInterval(() => void check(), 30000);
    return () => clearInterval(timer);
  }, []);
  async function openAdvanced() {
    if (window.threeBodyDesktop) {
      const c = await window.threeBodyDesktop.connection();
      setUrl(c.url || "");
    }
    setAdvanced(true);
  }
  return (
    <section className="sync-panel">
      <div className="sync-summary">
        <span className="sync-symbol">
          {state === "ready" ? (
            <CheckCircle size={34} />
          ) : (
            <CloudArrowUp size={34} />
          )}
        </span>
        <h3>
          {state === "ready"
            ? tr("内容已同步")
            : state === "checking"
              ? tr("正在同步")
              : tr("暂时无法同步")}
        </h3>
        <p>
          {state === "ready"
            ? tr("消息、文件与记忆会随账号自动同步。")
            : state === "checking"
              ? tr("正在检查同步状态…")
              : tr("请检查网络，连接恢复后会继续同步。")}
        </p>
        {checked && (
          <small>
            {tr("最近检查")} · {checked}
          </small>
        )}
      </div>
      <button
        className="sync-row"
        onClick={() => void check()}
        disabled={state === "checking"}
      >
        <ArrowClockwise size={20} />
        <span>{tr("检查同步状态")}</span>
        <CaretRight size={18} />
      </button>
      {!advanced && (
        <button className="sync-secondary" onClick={() => void openAdvanced()}>
          {tr("使用自部署服务")}
        </button>
      )}
      {advanced && (
        <section className="sync-advanced">
          <div className="section-heading">
            <h3>{tr("自部署服务")}</h3>
            <button type="button" onClick={() => setAdvanced(false)}>
              {tr("收起设置")}
            </button>
          </div>
          <p className="quiet-note">
            {tr("仅在使用你自己部署的平台时更改，普通使用无需设置。")}
          </p>
          {window.threeBodyDesktop ? (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                try {
                  await window.threeBodyDesktop!.saveConnection(url);
                  setMessage(
                    tr("连接配置已保存，下次启动生效；当前工作不会被中断。"),
                  );
                } catch {
                  setMessage(tr("请输入HTTPS服务器地址，或本机回环地址"));
                }
              }}
            >
              <label>
                {tr("服务器地址")}
                <input
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  type="url"
                  required
                  maxLength={2048}
                  placeholder="https://qianji.example.org"
                />
              </label>
              <button className="primary full">{tr("保存连接配置")}</button>
            </form>
          ) : (
            <p className="quiet-note">
              {tr("网页端请直接打开目标服务器地址登录。")}
            </p>
          )}
          {message && (
            <p role="status" className="quiet-note">
              {message}
            </p>
          )}
        </section>
      )}
    </section>
  );
}
