const { ipcRenderer } = require("electron");
window.addEventListener("DOMContentLoaded", async () => {
  const info = await ipcRenderer.invoke("vault:display");
  if (!info) return;
  const $ = (q) => document.querySelector(q);
  const { en, agent, alias, folder, site, replace } = info;
  $("h1").textContent =
    (replace
      ? en
        ? "Replace login · "
        : "更新登录信息 · "
      : en
        ? "Save login · "
        : "保存登录信息 · ") + alias;
  $("strong").textContent = site;
  $("output").textContent = agent + " · " + folder;
  const labels = en
    ? [
        "Sign-in path, e.g. /login",
        "Username or email",
        "Password",
        "Allow " +
          agent +
          " to fill this login on this site when I name this account in my private chat.",
      ]
    : [
        "登录页面路径，例如 /login",
        "账号或邮箱",
        "密码",
        "允许 " +
          agent +
          " 在我的私信明确指定此账号时，向上方网站填入登录信息。",
      ];
  document
    .querySelectorAll("span")
    .forEach((s, i) => (s.textContent = labels[i]));
  $("small").textContent = en
    ? "Encrypted on this PC. Check the site before saving. You submit the form. Replacing a login overwrites its old password."
    : "只在本机加密保存。请核对网站，登录表单由你提交。更新账号会覆盖旧密码。";
  $("button").textContent = en ? "Cancel" : "取消";
  $("button").onclick = () => ipcRenderer.send("vault:save", null);
  $("button[type=submit]").textContent = en ? "Save locally" : "加密保存";
  $("form").onsubmit = (event) => {
    event.preventDefault();
    ipcRenderer.send("vault:save", {
      name: $("#name").value.trim(),
      password: $("#password").value,
      path: $("#path").value,
      delegated: $("#delegate").checked,
    });
    $("form").reset();
    $("main").hidden = true;
  };
  $("main").hidden = false;
  $("#name").focus();
});
