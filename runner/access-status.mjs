// Describe one validated project binding. Chat history is never a source of authority.
export function projectRights(access) {
  return Object.fromEntries(
    ["read", "write", "execute", "mcp"].map((key) => [
      key,
      access?.rights?.[key] === true,
    ]),
  );
}

export function sourceOf(job) {
  if (!job.sourceMessageId) return job.context?.at(-1);
  return job.context?.find((m) => m.id === job.sourceMessageId);
}

function addressText(row, agent) {
  const mentions = row.mentions || [];
  if (
    mentions.length &&
    !mentions.some((m) => m.kind === "all" || m.memberId === agent)
  )
    return "";
  let s = String(row.body || "");
  for (const m of [...mentions].sort((a, b) => b.start - a.start)) {
    if (
      Number.isInteger(m.start) &&
      m.start >= 0 &&
      m.end > m.start &&
      m.end <= s.length
    )
      s = s.slice(0, m.start) + " " + s.slice(m.end);
  }
  return s
    .trim()
    .replace(/[?？!！。.\s]+$/u, "")
    .trim();
}
// Match short standalone questions, not commands with a URL, filename or other target.
function checkZh(text) {
  const subject = text.replace(
    /^(?:请问|确认一下|你们|你|大家)?(?:现在|目前|当前)?(?:你们|你|大家)?(?:都|是否|还)?/u,
    "",
  );
  const ability =
    /^(?:能不能|可以|能|可不可以|有没有权限|有权限|可否)(?:直接)?(?:操作|控制|使用|访问|读写|读取|写入|执行|运行)(?:我的|我|这台|本机|当前|项目|的){0,3}(?:电脑|桌面|软件|浏览器|文件夹|文件|命令|程序|MCP)(?:了吗|了没|吗|么|没|嘛|呢|了)?$/iu;
  if (ability.test(subject)) return true;
  const parts = subject.split("权限");
  if (parts.length !== 2) return false;
  const scope = parts[0].replace(
    /^(?:已经|已)?(?:查看|核实|检查|有没有|有哪些|都有哪些|有什么|有啥|有|具备|获得|拿到|获取|开启|开通|拥有|能用|可用)?(?:了)?(?:什么|哪些|多少)?/u,
    "",
  );
  return (
    /^(?:操作|访问|控制|电脑|文件夹|文件|项目|读写|写入|执行|命令|浏览器|与|和|桌面|软件|MCP|GUI|系统|的){0,6}$/iu.test(
      scope,
    ) &&
    /^(?:有哪些|是什么|够不够|如何|开了|开通了|生效了|有了|正常|到位了|是否生效|可以了|已开启|开好|开启了|开通|生效|是否开启|状态)?(?:了吗|了没|没有|了|吗|么|呢|嘛|没|吧)?$/u.test(
      parts[1],
    )
  );
}
const askZh =
  /^(?:麻烦你|请你|你|请)?(?:帮我)?(?:请求|发起|申请|发起申请|发起请求)(?:一下|下|一个|一次)?(?:操作|电脑|浏览器|软件|文件|读写|执行|MCP|桌面|GUI|与|和)*权限(?:[，, ]*(?:我给你|我来|我帮你)(?:开启|开通|开|批准|授权|审批|同意))?$/iu;
const checkEn =
  /^(?:what (?:permissions|access) do you (?:currently )?have|(?:can you|do you have permission to) (?:operate|control|use|access) (?:my |the )?(?:computer|browser|desktop|files)|(?:please )?(?:request|check|show)(?: your| my| the)?(?: browser| computer| file| software| mcp)? (?:access|permissions?))$/i;
const followUp =
  /^(?:那|我开了|已经开了|已开启|我已开启|我已批准|我已经开了)?[，, ]*(?:现在|这下|这回|这次)?(?:可以了吗|可以了么|可以了没|可以没|可以不|可以吗|行了吗|行了没|好了吗|有了吗|能用了么|能用了吗|再看看|再试一下|权限呢|可以了吧|好了没|能了吗|现在呢|现在怎么样|what about now|how about now|can you now|does it work now|is it working now)$/iu;
const isCheck = (text) =>
  text.length > 0 &&
  text.length <= 80 &&
  (askZh.test(text) || checkZh(text) || checkEn.test(text));

// A bare "ready now?" can mean anything. It is an access check only immediately
// after a matching question by this human to this agent, in the same channel.
export function accessQuestion(job) {
  const source = sourceOf(job);
  if (
    !source ||
    source.senderKind !== "human" ||
    !job.requesterId ||
    source.sender_id !== job.requesterId ||
    source.attachments?.length ||
    job.discussionDepth ||
    source.channel_id !== job.channelId
  )
    return null;
  const q = addressText(source, job.agentId);
  if (!isCheck(q)) {
    if (!followUp.test(q)) return null;
    const prev = job.context
      .slice(0, job.context.indexOf(source))
      .reverse()
      .find((m) => m.senderKind === "human");
    const timestamp = (v) => (typeof v === "number" ? v : Date.parse(v));
    const delay = timestamp(source.created) - timestamp(prev?.created);
    if (
      !prev ||
      prev.sender_id !== source.sender_id ||
      prev.channel_id !== source.channel_id ||
      prev.attachments?.length ||
      !(source.seq > prev.seq) ||
      !(delay >= 0 && delay <= 900000) ||
      !isCheck(addressText(prev, job.agentId))
    )
      return null;
  }
  return {
    en: !/[\u3400-\u9fff]/u.test(q),
    request: askZh.test(q) || /\brequest\b/i.test(q),
  };
}

export function accessReply({ en, request }, access) {
  const r = projectRights(access);
  const labels = en
    ? {
        read: "read files",
        write: "edit files",
        execute: "run commands",
        mcp: "use browsers and apps (MCP)",
      }
    : {
        read: "读取文件",
        write: "编辑文件",
        execute: "运行命令",
        mcp: "操作浏览器与软件（MCP）",
      };
  const list = (state) =>
    Object.keys(r)
      .filter((k) => r[k] === state)
      .map((k) => labels[k])
      .join(en ? ", " : "、");
  const result = [];
  if (!access) {
    result.push(
      en
        ? "Qianji access check · No approved project folder is attached to this message. Ask the computer owner to check the agent in the project group under Me → Computers & folders."
        : "千机权限核对 · 这条消息没有关联已批准的项目文件夹。请电脑所有人在项目群里发起操作，并到「我 → 电脑与文件夹」核对该智能体的授权。",
    );
  } else {
    const enabled = list(true),
      missing = list(false);
    result.push(
      en
        ? "Qianji access check · Granted for this project: " +
            (enabled || "none") +
            "."
        : "千机权限核对 · 当前项目已授权" +
            (enabled ? "：" + enabled : "的操作：无") +
            "。",
    );
    if (missing)
      result.push(
        en
          ? "Not granted: " +
              missing +
              ". See Me → " +
              (!r.mcp ? "Browser & software" : "Computers & folders") +
              "."
          : "未开启：" +
              missing +
              "。电脑所有人可在「我 → " +
              (!r.mcp ? "浏览器与软件" : "电脑与文件夹") +
              "」里核对。",
      );
    if (r.execute || r.mcp) {
      const actions = [
        r.execute && (en ? "Commands" : "命令"),
        r.mcp && (en ? "app actions" : "软件操作"),
      ]
        .filter(Boolean)
        .join(en ? " and " : "和");
      const automatic = access.rights.autoApprove === true;
      result.push(
        actions +
          (automatic
            ? en
              ? " are auto-approved for this task within the current grant. Logins and file delivery still need confirmation."
              : "在本次任务的授权范围内已开启自动审批。登录验证和文件交付仍需本人确认。"
            : en
              ? " require individual approval. Review pending actions in Notifications → All."
              : "本次需逐次审批。实际发起的申请可在「通知 → 全部」中查看。"),
      );
    }
  }
  if (request)
    result.push(
      en
        ? "No approval request was sent. Specify the exact task so I can request approval when needed."
        : "本次没有发起审批。请告诉我具体要做什么，例如「打开浏览器访问指定网址」，需要审批时再提交。",
    );
  else
    result.push(
      en ? "No operation was run." : "本次只核对授权，没有运行操作。",
    );
  return { ok: true, body: result.join("\n"), read: true, accessCheck: true };
}
