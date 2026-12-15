// Offline UI fixture. Only fabricated conversations and a synthetic desktop are used.
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
const members = [
  ["me", "林夏", "human"],
  ["yu", "余安", "human"],
  ["yi", "一禾", "human"],
  ["agent-codex", "Codex", "agent"],
  ["agent-antigravity", "Antigravity", "agent"],
  ["agent-qoder", "Qoder", "agent"],
].map(([id, name, kind]) => ({
  id,
  name,
  kind,
  role: id === "me" ? "owner" : "",
  provider: id.split("-")[1],
}));
const at = (minutes) =>
  new Date(new Date().setHours(10, minutes, 0, 0)).toISOString();
const channels = [
  ["gallery", "拾光相册 · 项目组", "新手势已通过测试，可以一起验收了。", 28, 2],
  ["agent-codex", "Codex", "预览页的改动已整理到开发分支。", 24, 0],
  ["yu", "余安", "好，我来画横屏的交互稿。", 17, 0],
  ["agent-antigravity", "Antigravity", "已补充深色模式下的对比度建议。", 9, 1],
  ["design", "设计讨论组", "一禾：封面先用第二版吧。", -9, 0],
  ["agent-qoder", "Qoder", "已整理本周的体验反馈。", -23, 0],
  ["yi", "一禾", "下午我再试一下平板上的效果。", -46, 0],
].map(([id, name, body, time, unread]) => {
  const group = ["gallery", "design"].includes(id);
  return {
    id,
    name,
    kind: group ? "group" : "direct",
    members: group ? members.map((m) => m.id) : ["me", id],
    last: { body, created: at(time) },
    created: at(time),
    unread,
  };
});
const chat = [
  ["yu", "照片放大后，手指一滑就跳到下一张了。大家觉得怎么改更顺手？", 18],
  ["agent-antigravity", "放大时让单指平移照片，回到原图大小后再左右切换。", 20],
  ["me", "同意，保留双击还原。@Codex 按这个方案改一下预览页。", 22],
  ["agent-codex", "新手势已通过测试，可以一起验收了。", 28],
].map(([sender_id, body, time], i) => ({
  id: "demo" + i,
  channel_id: "gallery",
  seq: i + 1,
  sender_id,
  created: at(time),
  body,
  mentions: [],
  attachments: [],
  reads: [],
  deliveries: [],
}));
const sessions = ["相册手势优化", "横屏预览适配", "相册封面排版"].map(
  (title, i) => ({
    title,
    id: "s" + i,
    notes: "",
    summary: "保留双击还原，放大后单指平移照片。",
    updated: Date.parse(at(28 - i * 10)),
    turns: 8 - i,
    compactCount: 1,
    native: false,
    linked: false,
    stale: false,
  }),
);
const target = {
  agentId: "agent-codex",
  agentName: "Codex",
  deviceName: "笔记本",
  workspaceId: "demo",
  workspaceName: "预览",
  projectName: "拾光",
  channelId: "gallery",
  online: true,
  isOwner: true,
  autoApprove: false,
  grantVersion: 1,
  approvalVersion: 0,
  rights: { read: true, write: true, execute: true, mcp: true },
};
export function demo() {
  let seq = 0,
    tap,
    image = "",
    mode = "light";
  const actions = [];
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    if (!url.pathname.startsWith("/api/")) {
      const file = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
      if (!/^[a-zA-Z0-9._/-]+$/.test(file) || file.includes("..")) {
        res.writeHead(404);
        res.end();
        return;
      }
      try {
        const bytes = readFileSync(
          fileURLToPath(new URL("../ui-dist/" + file, import.meta.url)),
        );
        res.setHeader(
          "Content-Type",
          {
            js: "application/javascript",
            css: "text/css",
            html: "text/html",
            svg: "image/svg+xml",
            png: "image/png",
          }[file.split(".").pop()] || "application/octet-stream",
        );
        res.end(bytes);
      } catch {
        res.writeHead(404);
        res.end();
      }
      return;
    }
    let body = "";
    for await (const chunk of req) body += chunk;
    const data = body ? JSON.parse(body) : {};
    const path = url.pathname.slice(4);
    const reply = (obj) => {
      res.writeHead(200, {
        "content-type": "application/json",
        "cache-control": "no-store",
      });
      res.end(JSON.stringify(obj));
    };
    if (path === "/health")
      return reply({ ok: true, schema: 1, version: "0.22.3" });
    if (path === "/bootstrap")
      return reply({ needsSetup: false, emailRequired: false });
    if (path === "/state")
      return reply({
        me: { ...members[0], language: "zh-CN", messageUnread: 3 },
        members,
        channels,
        notifications: [],
        interactions: [],
        appearance: {
          mode,
          accent: "ocean",
          theme: "classic",
          reduceMotion: true,
          reduceTransparency: false,
          version: 1,
        },
      });
    if (path === "/events") {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write("event: ready\ndata: {}\n\n");
      return;
    }
    if (path === "/computer/targets") return reply({ targets: [target] });
    if (path === "/computer/workspaces") return reply([]);
    if (path.endsWith("/messages")) return reply(chat);
    if (path === "/work-sessions")
      return reply({
        sessions,
        provider: "codex",
        currentId: "s0",
        group: true,
        canEditShared: true,
        canEditPersonal: true,
        personalNotes: "",
        sharedNotes: "",
        revision: 0,
      });
    if (path === "/desk-view/options")
      return reply({
        group: true,
        computers: [{ name: "工作电脑", online: true, installationId: "demo" }],
        members: [members[1]],
        grants: [],
        received: [],
      });
    if (path === "/desk-view/frame")
      return reply({
        image: data.imageSeq ? "" : image,
        imageSeq: image ? 1 : 0,
        stage: data.stage,
        control: data.control,
        seq: ++seq,
        frameAgeMs: 1,
        tapReady: data.control,
        canTap: true,
        liveEdit: true,
        ownerPointer: true,
        directTouch: true,
        ...(tap ? { tapSeq: tap.seq, tapResult: "done", editable: true } : {}),
      });
    if (path.startsWith("/desk-view/")) actions.push({ path, ...data });
    if (path === "/desk-view/connect") {
      tap = null;
      return reply({
        viewer: "demo",
        preview: data.preview,
        remainingMs: 300000,
      });
    }
    if (path === "/desk-view/tap") tap = data;
    if (path === "/desk-view/invite") return reply({ code: "0000" });
    return reply({ ok: true });
  });
  return {
    server,
    actions,
    setImage(s) {
      image = s;
    },
    dark() {
      mode = "dark";
    },
  };
}
