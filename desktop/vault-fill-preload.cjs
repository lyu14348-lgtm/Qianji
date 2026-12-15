// Sandboxed, isolated world. Only fill a single visible sign-in form on
// the exact page chosen on the PC. Never expose a JS bridge to that page.
const { ipcRenderer } = require("electron");
function loginFields(doc, site, filledPassword = "") {
  const inputs = Array.from(doc.querySelectorAll("input"));
  const visible = (field) =>
    !field.disabled &&
    !field.readOnly &&
    field.getClientRects().length > 0 &&
    field.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
  const passwords = inputs.filter((n) => n.type === "password");
  const password = passwords[0],
    form = password?.form;
  if (
    passwords.length !== 1 ||
    !form ||
    !visible(password) ||
    /(?:^|\s)(?:new-password|one-time-code)(?:\s|$)/i.test(
      password.getAttribute("autocomplete") || "",
    ) ||
    password.value !== filledPassword ||
    form.method !== "post"
  )
    return null;
  function validAction(action) {
    try {
      const target = new URL(action);
      return target.origin === site && !target.username && !target.password;
    } catch {
      return false;
    }
  }
  if (
    !validAction(form.action) ||
    Array.from(form.elements).some(
      (n) =>
        (n.hasAttribute("formaction") && !validAction(n.formAction)) ||
        (n.hasAttribute("formmethod") && n.formMethod !== "post"),
    )
  )
    return null;
  const names = inputs.filter(
    (n) =>
      n.form === form &&
      ["text", "email", "tel"].includes(n.type) &&
      visible(n) &&
      !/(?:^|\s)(?:one-time-code|new-password)(?:\s|$)/i.test(
        n.getAttribute("autocomplete") || "",
      ),
  );
  if (names.length !== 1) return null;
  return { name: names[0], password, form, action: form.action };
}
async function fillOnce(info) {
  if (!info || location.href !== info.url || window.top !== window)
    return false;
  let fields;
  for (let tries = 0; tries < 65; tries++) {
    if (location.href !== info.url) return false;
    fields = loginFields(document, info.site);
    if (fields) break;
    await new Promise((r) => setTimeout(r, 200));
  }
  if (!fields) return false;
  const value = await ipcRenderer.invoke("vault:claim");
  const unchanged = (filledPassword = "") => {
    if (location.href !== info.url) return false;
    const fresh = loginFields(document, info.site, filledPassword);
    return (
      fresh?.name === fields.name &&
      fresh.password === fields.password &&
      fresh.form === fields.form &&
      fresh.action === fields.action
    );
  };
  if (
    !value ||
    !unchanged() ||
    (fields.name.value && fields.name.value !== value.name)
  )
    return false;
  const apply = (field, text) => {
    field.value = text;
    field.dispatchEvent(new Event("input", { bubbles: true }));
    field.dispatchEvent(new Event("change", { bubbles: true }));
  };
  apply(fields.name, value.name);
  if (!unchanged() || fields.name.value !== value.name) return false;
  apply(fields.password, value.password);
  return unchanged(value.password) && fields.name.value === value.name;
}
if (typeof window !== "undefined" && window.top === window) {
  window.addEventListener("DOMContentLoaded", async () => {
    const info = await ipcRenderer.invoke("vault:target").catch(() => null);
    if (!info) return;
    const ok = await fillOnce(info).catch(() => false);
    ipcRenderer.send("vault:receipt", ok);
  });
}
