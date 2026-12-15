// Run with Electron in an isolated temp profile. All HTTPS responses are
// synthetic and local to a disposable in-memory session, no external sign-in.
const { app, BrowserWindow, powerMonitor, safeStorage } = require("electron");
const { mkdtempSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { randomUUID } = require("node:crypto");
const assert = require("node:assert/strict");
const { createVaultWindows } = require("../../desktop/vault-window.cjs");
app.setPath("userData", mkdtempSync(join(tmpdir(), "threebody-form-fixture-")));
app.on("window-all-closed", () => {});
app
  .whenReady()
  .then(async () => {
    const site = "https://test.invalid";
    const name = "fixture-user",
      password = randomUUID();
    assert.ok(await safeStorage.isAsyncEncryptionAvailable());
    const encrypted = await safeStorage.encryptStringAsync(password);
    assert.equal(
      (await safeStorage.decryptStringAsync(encrypted)).result,
      password,
    );
    const parent = new BrowserWindow({ show: false });
    let fixture,
      screenStops = 0,
      submits = 0;
    class TestWindow extends BrowserWindow {
      constructor(options) {
        super({ ...options, show: false, parent: undefined, modal: false });
        this.show = () => {};
        this.webContents.session.protocol.handle("https", (req) => {
          if (req.method !== "GET") submits++;
          return new Response("<!doctype html><meta charset=utf-8>" + fixture, {
            headers: { "Content-Type": "text/html" },
          });
        });
      }
    }
    const vault = createVaultWindows({
      parent,
      BrowserWindow: TestWindow,
      powerMonitor,
      stopSharing: () => screenStops++,
    });
    const fields =
      '<input name="username" type="email"><input type="password" name="password">';
    const run = async (html, expected, permitted = true, changed = false) => {
      fixture = html;
      let claimed = 0;
      const result = await vault.fill({
        site,
        path: "/login",
        stillAllowed: async () => true,
        claim: async () => {
          claimed++;
          return permitted ? { name, password } : null;
        },
      });
      assert.equal(result, expected);
      assert.equal(claimed, expected || !permitted || changed ? 1 : 0);
      assert.equal(vault.blocked(), expected);
      vault.closeAll();
      assert.equal(vault.blocked(), false);
    };
    await run('<form method="post">' + fields + "</form>", true);
    await run('<form method="post">' + fields + "</form>", false, false);
    await run(
      '<form method="post" action="https://other.invalid/">' +
        fields +
        "</form>",
      false,
    );
    await run(
      '<form method="post">' +
        fields +
        '<input type="password" name="new_password"></form>',
      false,
    );
    await run(
      '<form method="post">' +
        fields.replace(
          'type="password"',
          'type="password" autocomplete="section-x new-password"',
        ) +
        "</form>",
      false,
    );
    await run(
      '<form method="post">' +
        fields.replace(
          'type="password"',
          'type="password" oninput="this.form.action=\'/changed\'"',
        ) +
        "</form>",
      false,
      true,
      true,
    );
    await run(
      '<form method="post">' +
        fields +
        '<button formaction="https://other.invalid/">Submit</button></form>',
      false,
    );
    assert.equal(submits, 0);
    assert.equal(screenStops, 7);
    fixture = '<form method="post">' + fields + "</form>";
    const revokedDuringReceipt = await vault.fill({
      site,
      path: "/login",
      claim: async () => ({ name, password }),
      stillAllowed: async () => false,
    });
    assert.equal(revokedDuringReceipt, false);
    assert.equal(vault.blocked(), false);
    let allowed = true;
    assert.equal(
      await vault.fill({
        site,
        path: "/login",
        claim: async () => ({ name, password }),
        stillAllowed: async () => allowed,
      }),
      true,
    );
    allowed = false;
    const deadline = Date.now() + 8500;
    while (vault.blocked() && Date.now() < deadline)
      await new Promise((r) => setTimeout(r, 100));
    assert.equal(vault.blocked(), false);
    assert.equal(submits, 0);
    console.log(
      "PASS sign-in window closed on withdrawal before and after receipt",
    );
    console.log(
      "PASS isolated Electron form, denial, cross-site, double password, new password, changed form, button override, no submit, OS encryption",
    );
    app.exit(0);
  })
  .catch((err) => {
    console.error(
      err.name,
      err.code || "failure",
      String(err.stack)
        .split("\n")
        .filter((l) => l.includes("vault-forms.cjs"))
        .slice(-1),
    );
    app.exit(1);
  });
