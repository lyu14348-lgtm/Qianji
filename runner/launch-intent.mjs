// Narrow an already bound grant for simple, standalone launches. This never
// creates a tool call, grants a right or approves an operation for the agent.
export function launchIntent(source, job) {
  if (!job.computerAccess || job.discussionDepth || source.attachments?.length)
    return;
  let text = String(source.body || "").trim();
  if (source.mentions?.length) {
    const [m] = source.mentions;
    if (
      source.mentions.length !== 1 ||
      m.start !== 0 ||
      m.memberId !== job.agentId ||
      !Number.isInteger(m.end) ||
      m.end < 2 ||
      !text.startsWith("@")
    )
      return;
    text = text.slice(m.end).trim();
  }
  text = text.replace(/[。！!]+$/u, "").trim();
  const target =
    text.match(
      /^(?:请)?(?:帮我|给我|麻烦你)?(?:在电脑上|在这台电脑上)?(?:打开|启动|运行)\s*(?:一下)?\s*(.+)$/u,
    )?.[1] ??
    text.match(/^(?:please )?(?:open|start|launch) (?:the )?(.+)$/i)?.[1];
  if (!target) return;
  if (/^(?:windows\s*)?(?:计算器|calculator|记事本|notepad)$/i.test(target))
    return {
      kind: "app",
      tool: "launch_app",
      app: /计算器|calculator/i.test(target) ? "calculator" : "notepad",
    };
  const page = target.replace(
    /^(?:(?:默认)?浏览器\s*(?:并)?(?:访问|打开|进入)?\s*|(?:default )?browser (?:at )?)/i,
    "",
  );
  if (
    /^(?:百度(?:首页)?|必应|谷歌|baidu|bing|google)$/i.test(page) ||
    (/^(?:搜索|搜一下|查询)\s*[\p{L}\p{N}_+ -]{1,80}$/u.test(page) &&
      !/(?:然后|接着|再|并|之后|最后|点击|登录|下载|打开|发送|输入|填写|告诉我|返回|总结|截图|如何|怎么|是否|可以吗|[吗呢]$)/u.test(
        page,
      ))
  )
    return { kind: "browser", tool: "open_url" };
  const url = page.trim();
  if (/^https?:\/\/[^\s<>"\\，。！？；]+$/i.test(url) && URL.canParse(url))
    return { kind: "browser", tool: "open_url", url: new URL(url).href };
}

export function launchAction(intent, action) {
  if (
    action.action !== "mcp_call_tool" ||
    action.program !== "three-body:windows" ||
    action.tool !== intent.tool ||
    (action.args != null &&
      (!Array.isArray(action.args) || action.args.length)) ||
    (action.cwd != null && action.cwd !== ".")
  )
    throw Error("OPERATION_NOT_GRANTED");
  let args;
  try {
    args = JSON.parse(action.input);
  } catch {
    throw Error("ACTION_INVALID");
  }
  if (!args || Object.keys(args).length !== 1) throw Error("ACTION_INVALID");
  if (intent.app) {
    if (args.app !== intent.app) throw Error("ACTION_INVALID");
  } else {
    if (
      typeof args.url !== "string" ||
      !/^https?:\/\//i.test(args.url) ||
      /[\x00-\x20"\\]/.test(args.url) ||
      !URL.canParse(args.url)
    )
      throw Error("ACTION_INVALID");
    const url = new URL(args.url);
    if (url.username || url.password || (intent.url && url.href !== intent.url))
      throw Error("ACTION_INVALID");
  }
  return { ...action, args: [], cwd: "." };
}

export function launchReply(intent, receipt, read, chinese) {
  if (!receipt)
    return { ok: false, read, body: "", reason: "software_not_requested" };
  if (receipt.ok !== true || receipt.result?.requested !== true)
    return { ok: false, read, body: "", reason: "operation_uncertain" };
  const confirmed = receipt.result.verified === true;
  const app =
    intent.app === "calculator"
      ? chinese
        ? "计算器"
        : "Calculator"
      : chinese
        ? "记事本"
        : "Notepad";
  const body = intent.app
    ? confirmed
      ? chinese
        ? "已打开" + app + "，已确认窗口可见。"
        : app + " opened. Its window is visible."
      : chinese
        ? "已请求打开" + app + "，尚未确认窗口是否出现。"
        : "Windows accepted the request to open " +
          app +
          ". Window not verified."
    : confirmed
      ? chinese
        ? "已在浏览器地址栏确认目标网址，未检查页面内容。"
        : "The browser shows the requested URL. Page contents were not checked."
      : chinese
        ? "Windows 已接受打开网页的请求，尚未确认页面是否加载。"
        : "Windows accepted the navigation request. Page load not verified.";
  return { ok: true, read, body };
}
