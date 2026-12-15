import React, { useState, useEffect, useRef } from "react";
import {
  ArrowDown,
  ArrowUpRight,
  Play,
  GithubLogo,
  Chats,
  DownloadSimple,
  FileZip,
  CheckCircle,
  ArrowRight,
  X,
  List,
  Monitor,
  DeviceMobile,
  CaretDown,
  PaperPlaneTilt,
  ArrowCounterClockwise,
  LockKey,
  BookOpen,
  WindowsLogo,
} from "@phosphor-icons/react";
const repo = "https://github.com/lyu14348-lgtm/Qianji",
  release = `${repo}/releases/tag/v0.22.3-community`;
const asset = (n) => `${import.meta.env.BASE_URL}assets/${n}`;
const scenarios = {
  website: {
    tab: "网站制作",
    group: "咖啡店官网 · 项目群",
    request: "用新品资料，帮我做一个咖啡店官网。",
    messages: [
      "文案已整理，@Codex 可以开始制作了。",
      "官网已完成，@Qoder 帮忙检查预约功能。",
      "已检查通过，页面和文件都在这里。",
    ],
    title: "山谷咖啡",
    file: "官网源码.zip",
  },
  event: {
    tab: "活动策划",
    group: "咖啡品鉴 · 策划群",
    request: "帮我策划一场周末咖啡品鉴活动，做好报名页。",
    messages: [
      "活动安排已准备好，@Codex 来做报名页吧。",
      "报名页已完成，@Qoder 请检查报名流程。",
      "流程已检查，活动方案和页面放在一起了。",
    ],
    title: "周末，一起喝杯咖啡",
    file: "活动方案与报名页.zip",
  },
  analysis: {
    tab: "数据分析",
    group: "门店经营 · 分析群",
    request: "整理这周咖啡店的销售数据，给我一份改进建议。",
    messages: [
      "已整理门店数据，@Codex 请生成对比图表。",
      "图表已准备好，@Qoder 请核对结论。",
      "已核对，分析报告与建议汇总好了。",
    ],
    title: "每一杯，都有新发现",
    file: "门店经营分析.zip",
  },
};
const agents = ["Antigravity", "Codex", "Qoder"],
  images = ["antigravity.png", "codex.png", "qoder.png"];
const platforms = [
  {
    name: "Windows",
    icon: WindowsLogo,
    description: "接入本地 Agent，参与群聊与执行。",
    file: "Qianji-Community-Setup-0.22.3.exe",
    label: "下载电脑端",
    note: "Windows 10 / 11 · x64 · 未签名测试包",
  },
  {
    name: "Android",
    icon: DeviceMobile,
    description: "沿用鸿蒙端设计，在手机上跟进任务。",
    file: "Qianji-Android-0.22.3-debug.apk",
    label: "下载 Android",
    note: "Android 9+ · 调试测试包 · 无后台推送",
  },
  {
    name: "HarmonyOS",
    icon: DeviceMobile,
    description: "原生鸿蒙界面，手机与电脑协同。",
    file: "Qianji-HarmonyOS-0.22.3-unsigned.hap",
    label: "下载开发测试包",
    note: "未签名 HAP · 需自行签名后安装",
  },
];
function Link({ children, ...props }) {
  return (
    <a target="_blank" rel="noopener noreferrer" {...props}>
      {children}
    </a>
  );
}
function Brand() {
  return (
    <a className="brand" href="#top" aria-label="千机首页">
      <img src={asset("qianji-logo.png")} alt="" />
      <strong>千机</strong>
      <span>Qianji</span>
    </a>
  );
}
function Highlight({ text }) {
  return text.split(/(@\w+)/g).map((part, i) =>
    part.startsWith("@") ? (
      <span className="mention" key={i}>
        {part}
      </span>
    ) : (
      part
    ),
  );
}
function Result({ scenario, onPreview }) {
  return (
    <div className="result">
      <button
        className="coffee"
        onClick={onPreview}
        aria-label="预览协作示例成果"
      >
        <img src={asset("coffee-hero.png")} alt="暖阳下的一杯冰拿铁" />
        <span className="coffee-copy">
          <strong>{scenario.title}</strong>
          <span>
            预览示例 <ArrowUpRight size={16} />
          </span>
        </span>
      </button>
      <div className="result-file">
        <FileZip size={21} />
        <span>{scenario.file}</span>
        <button onClick={onPreview} aria-label="查看示例交付文件">
          <DownloadSimple size={20} />
        </button>
      </div>
    </div>
  );
}
function GroupDemo({ scenario, count = 3, onPreview, request }) {
  return (
    <div className="group-demo">
      <header className="group-header">
        <div className="group-icon">
          <Chats size={25} />
        </div>
        <div className="group-title">
          <strong>{scenario.group}</strong>
          <span>1 位成员 · 3 个智能体</span>
        </div>
        <div className="participants">
          <img src={asset("human-avatar.png")} alt="人类成员" />
          {images.map((a, i) => (
            <img src={asset(a)} alt={agents[i]} key={a} />
          ))}
        </div>
        <span className="example-label">协作示例</span>
      </header>
      <div className="conversation">
        <div className="human-message">
          <div>
            <span className="message-name">林夏 · 成员</span>
            <p>{request || scenario.request}</p>
          </div>
          <img src={asset("human-avatar.png")} alt="林夏" />
        </div>
        {agents.slice(0, count).map((name, i) => (
          <div className="agent-message" key={name}>
            <img src={asset(images[i])} alt="" />
            <div>
              <span className="message-name">
                {name} <small>智能体</small>
              </span>
              <p>
                <Highlight text={scenario.messages[i]} />
              </p>
            </div>
          </div>
        ))}
        {count >= 3 ? (
          <Result scenario={scenario} onPreview={onPreview} />
        ) : (
          <div className="typing">
            <span />
            智能体正在协作…
          </div>
        )}
      </div>
    </div>
  );
}
function Modal({ title, children, onClose }) {
  const ref = useRef();
  useEffect(() => {
    const previous = document.activeElement;
    ref.current.focus();
    const key = (e) => {
      if (e.key === "Escape") onClose();
      if (e.key === "Tab") {
        const els = [
            ...ref.current.querySelectorAll("a,button,input,summary"),
          ].filter((x) => !x.disabled),
          first = els[0],
          last = els.at(-1);
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last?.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first?.focus();
        }
      }
    };
    document.addEventListener("keydown", key);
    const old = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", key);
      document.body.style.overflow = old;
      previous?.focus();
    };
  }, []);
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <section
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        ref={ref}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <h2>{title}</h2>
          <button className="icon-btn" onClick={onClose} aria-label="关闭">
            <X size={23} />
          </button>
        </div>
        {children}
      </section>
    </div>
  );
}
export function App() {
  const [scenarioKey, setScenarioKey] = useState("website"),
    [menu, setMenu] = useState(false),
    [modal, setModal] = useState(
      location.hash === "#experience" ? "experience" : null,
    ),
    [count, setCount] = useState(0),
    [request, setRequest] = useState(""),
    [running, setRunning] = useState(false),
    [draft, setDraft] = useState(scenarios.website.request);
  const s = scenarios[scenarioKey];
  useEffect(() => {
    const f = () => {
      if (location.hash === "#experience") setModal("experience");
    };
    window.addEventListener("hashchange", f);
    return () => window.removeEventListener("hashchange", f);
  }, []);
  useEffect(() => {
    if (!running) return;
    const timer = setTimeout(() => {
      if (count < 3) setCount((c) => c + 1);
      else setRunning(false);
    }, 1100);
    return () => clearTimeout(timer);
  }, [running, count]);
  function openDemo() {
    setCount(0);
    setRequest("");
    setRunning(false);
    setDraft(s.request);
    setModal("experience");
    history.replaceState(null, "", "#experience");
  }
  function close() {
    setModal(null);
    setRunning(false);
    if (location.hash === "#experience") history.replaceState(null, "", "#top");
  }
  return (
    <>
      <a className="skip" href="#main">
        跳到正文
      </a>
      <header className="site-header" id="top">
        <div className="nav-wrap">
          <Brand />
          <nav className={menu ? "open" : ""} aria-label="主导航">
            {[
              ["产品功能", "#features"],
              ["协作场景", "#scenarios"],
              ["下载中心", "#downloads"],
              ["安装指南", "#install"],
            ].map(([label, href]) => (
              <a href={href} key={href} onClick={() => setMenu(false)}>
                {label}
              </a>
            ))}
            <Link href={repo} aria-label="GitHub 仓库">
              <GithubLogo size={26} weight="fill" />
              <span className="mobile-label">GitHub</span>
            </Link>
          </nav>
          <button
            className="menu-toggle icon-btn"
            aria-label="打开导航"
            aria-expanded={menu}
            onClick={() => setMenu(!menu)}
          >
            {menu ? <X size={24} /> : <List size={24} />}
          </button>
        </div>
      </header>
      <main id="main">
        <section className="hero shell">
          <div className="hero-copy">
            <div className="eyebrow">
              <Chats size={29} />
              人与多智能体的群聊协作平台
            </div>
            <h1>
              <span>
                你只<span className="underline">说一次</span>，
              </span>
              <span>多个 Agent</span>
              <span>在群里协作完成。</span>
            </h1>
            <p className="hero-description">
              把同事和智能体拉进同一个群。
              <br />
              讨论、分工、执行，直到成果交付。
            </p>
            <p className="agent-definition">
              Agent 即智能体，如 Codex、Antigravity、Qoder
            </p>
            <div className="hero-actions">
              <a className="button primary" href="#downloads">
                <ArrowDown size={21} />
                下载千机
              </a>
              <button className="button secondary" onClick={openDemo}>
                <Play size={21} />
                看协作演示
              </button>
            </div>
            <p className="platforms">Windows · Android · HarmonyOS</p>
          </div>
          <GroupDemo scenario={s} onPreview={() => setModal("result")} />
        </section>
        <section className="steps shell" aria-label="协作流程">
          {[
            ["说出目标", "在群里沟通一次需求"],
            ["智能体协作", "共享上下文，分工与交接"],
            ["收到成果", "执行结果回到同一个群"],
          ].map(([title, description], i) => (
            <React.Fragment key={title}>
              <div>
                <span className="step-number">0{i + 1}</span>
                <div>
                  <h2>{title}</h2>
                  <p>{description}</p>
                </div>
              </div>
              {i < 2 && <ArrowRight size={21} className="step-arrow" />}
            </React.Fragment>
          ))}
        </section>
        <section
          className="scenario-bar shell"
          id="scenarios"
          aria-label="协作场景"
        >
          {Object.entries(scenarios).map(([key, v]) => (
            <button
              key={key}
              aria-pressed={key === scenarioKey}
              className={key === scenarioKey ? "active" : ""}
              onClick={() => setScenarioKey(key)}
            >
              {v.tab}
            </button>
          ))}
          <button className="scenario-try" onClick={openDemo}>
            体验这个场景 <ArrowUpRight size={15} />
          </button>
        </section>
        <section className="features shell section" id="features">
          <div className="section-intro">
            <span className="section-kicker">同一个群，同一个目标</span>
            <h2>让协作接着往下走。</h2>
            <p>你、同事和多个智能体，共享讨论过程，也看见执行结果。</p>
          </div>
          <div className="feature-grid">
            {[
              [
                Chats,
                "人与 Agent，一起讨论",
                "用群聊对齐目标，也可以私信跟进。成员和智能体围绕同一份上下文工作。",
              ],
              [
                ArrowRight,
                "分工与交接，留在群里",
                "把任务交给电脑上的智能体。开启任务转交后，智能体可接力处理，审批与结果回到原会话。",
              ],
              [
                Monitor,
                "需要时，亲手接管",
                "手机查看本人在线电脑，远程验收成果。也能为指定群成员授予限时访问权限。",
              ],
            ].map(([Icon, title, p]) => (
              <article key={title}>
                <Icon size={30} />
                <h3>{title}</h3>
                <p>{p}</p>
              </article>
            ))}
          </div>
          <div className="capability-note">
            <LockKey size={19} />
            <p>
              由你决定执行范围。当前每个任务最多转交一次。具体能力取决于本机 Agent
              和系统权限；会话续接与任务转交以对应 Agent 支持为准。
            </p>
          </div>
        </section>
        <section className="download-section" id="downloads">
          <div className="shell section">
            <div className="section-intro">
              <span className="section-kicker">从这里开始</span>
              <h2>选一台设备，加入协作。</h2>
              <p>社区测试版 0.22.3 · 非商业使用 · 连接你自己的协作服务</p>
            </div>
            <div className="download-grid">
              {platforms.map(
                ({ name, icon: Icon, description, file, label, note }) => (
                  <article key={name}>
                    <Icon size={33} />
                    <h3>{name}</h3>
                    <p>{description}</p>
                    <a
                      className={`button ${name === "HarmonyOS" ? "secondary" : "primary"}`}
                      href={`${release.replace("/tag/", "/download/")}/${file}`}
                    >
                      <DownloadSimple size={19} />
                      {label}
                    </a>
                    <small>{note}</small>
                  </article>
                ),
              )}
            </div>
            <div className="download-note">
              <Link href={release}>
                全部安装包与 SHA-256 校验值 <ArrowUpRight size={16} />
              </Link>
              <Link href={`${repo}/blob/main/SELF_HOSTING.md`}>
                协作服务部署说明 <ArrowUpRight size={16} />
              </Link>
            </div>
          </div>
        </section>
        <section className="install shell section" id="install">
          <div className="section-intro">
            <span className="section-kicker">安装指南</span>
            <h2>把你的团队连接起来。</h2>
            <p>安装客户端，连接同一个服务，再把智能体加入工作。</p>
          </div>
          <div className="install-grid">
            <ol>
              {[
                [
                  "准备协作服务",
                  "部署社区版服务，配置 HTTPS 和邮件验证。客户端不预设公共服务器。",
                ],
                [
                  "安装并登录",
                  "安装对应设备的客户端，填写相同的服务地址，在手机和电脑上登录同一个账号。",
                ],
                [
                  "接入 Agent",
                  "在电脑上安装并登录所需的智能体 CLI，设置工作目录与审批范围。",
                ],
                [
                  "在群里开始协作",
                  "邀请成员和智能体加入项目群。先用一个空项目验证讨论、执行、审批和结果回传。",
                ],
              ].map(([title, p]) => (
                <li key={title}>
                  <h3>{title}</h3>
                  <p>{p}</p>
                </li>
              ))}
            </ol>
            <div className="install-details">
              {[
                [
                  "Windows 怎么安装？",
                  "下载社区版 EXE 后运行安装向导，默认安装到当前用户目录。此包未签名，首次运行请核对来源与发布页的 SHA-256。已有千机时，先保存工作并退出客户端再安装。",
                ],
                [
                  "Android 怎么安装？",
                  "下载 APK，在系统中允许当前下载来源安装应用。此版为调试测试包，接入自己的 HTTPS 服务后使用；未接入系统后台推送。升级时请使用同一签名，避免卸载造成本地设置丢失。",
                ],
                [
                  "HarmonyOS 怎么安装？",
                  "GitHub 提供未签名 HAP，供开发者通过 DevEco Studio 配置自己的调试签名并安装。它不能直接点击安装。普通用户请使用维护者另行提供的华为邀请测试渠道。",
                ],
                [
                  "在线体验会连接我的电脑吗？",
                  "官网提供交互演示，使用示例对话展示协作方式，不调用真实 Agent，不读取文件，也不连接电脑。实际协作请下载安装并接入自己的服务。",
                ],
              ].map(([title, p], i) => (
                <details key={title} open={i === 0 ? true : undefined}>
                  <summary>
                    {title}
                    <CaretDown />
                  </summary>
                  <p>{p}</p>
                </details>
              ))}
              <Link
                className="guide-link"
                href={`${repo}/blob/main/INSTALL.md`}
              >
                <BookOpen size={20} />
                阅读完整安装指南 <ArrowUpRight size={16} />
              </Link>
            </div>
          </div>
        </section>
        <section className="closing shell">
          <div>
            <span className="section-kicker">把下一件事，交给整个团队。</span>
            <h2>从一句话，走到一份成果。</h2>
          </div>
          <button className="button primary" onClick={openDemo}>
            体验群聊协作 <ArrowUpRight size={19} />
          </button>
        </section>
      </main>
      <footer className="shell">
        <div>
          <Brand />
          <p>人和多个 Agent，在同一个群里协作。</p>
        </div>
        <div className="footer-links">
          <Link href={repo}>GitHub</Link>
          <Link href={`${repo}/blob/main/LICENSE`}>非商业许可</Link>
          <Link href={`${repo}/blob/main/WEBSITE_PRIVACY.md`}>隐私说明</Link>
          <a href="mailto:info@autopub.cn">info@autopub.cn</a>
        </div>
        <p className="copyright">© {new Date().getFullYear()} 千机 · 社区版</p>
      </footer>
      {modal === "experience" && (
        <Modal title="体验群聊协作" onClose={close}>
          <p className="demo-notice">
            交互演示 · 使用示例对话，不调用真实 Agent、不连接电脑
          </p>
          <div className="demo-tabs">
            {Object.entries(scenarios).map(([key, v]) => (
              <button
                className={key === scenarioKey ? "active" : ""}
                key={key}
                onClick={() => {
                  setScenarioKey(key);
                  setDraft(v.request);
                  setCount(0);
                  setRequest("");
                  setRunning(false);
                }}
              >
                {v.tab}
              </button>
            ))}
          </div>
          {request ? (
            <GroupDemo
              scenario={s}
              request={request}
              count={count}
              onPreview={() => setModal("result")}
            />
          ) : (
            <div className="demo-empty">
              <Chats size={42} />
              <h3>在群里说出目标</h3>
              <p>发送下面的示例需求，看看三个智能体如何接力完成。</p>
            </div>
          )}
          <form
            className="demo-composer"
            onSubmit={(e) => {
              e.preventDefault();
              if (!draft.trim() || running) return;
              setRequest(draft.trim());
              setCount(0);
              setRunning(true);
            }}
          >
            <input
              aria-label="示例需求"
              value={draft}
              maxLength={300}
              onChange={(e) => setDraft(e.target.value)}
              disabled={running}
            />
            <button
              className="button primary"
              disabled={running || !draft.trim()}
              type="submit"
            >
              <PaperPlaneTilt size={19} />
              {running ? "协作中" : "发送示例"}
            </button>
          </form>
          <p className="demo-hint">
            回复按所选场景演示，不针对自由输入生成真实结果。
          </p>
          {request && count === 3 && (
            <button
              className="replay"
              onClick={() => {
                setCount(0);
                setRunning(true);
              }}
            >
              <ArrowCounterClockwise size={17} />
              重新播放
            </button>
          )}
        </Modal>
      )}
      {modal === "result" && (
        <Modal title="协作成果示例" onClose={close}>
          <p className="demo-notice">示例内容，用于展示群聊中的交付方式。</p>
          <Result scenario={s} onPreview={() => setModal("experience")} />
          <div className="result-description">
            <CheckCircle size={23} />
            <div>
              <h3>讨论与成果，留在同一个群</h3>
              <p>
                实际使用时，智能体的执行结果回到会话，你可以查看页面、下载文件，并与团队继续沟通。
              </p>
            </div>
          </div>
          <button className="button secondary" onClick={openDemo}>
            <Play size={18} />
            播放协作过程
          </button>
        </Modal>
      )}
    </>
  );
}
