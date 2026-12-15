import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { runApprovedCommand } from "../../desktop/scoped-command.mjs";
test("built-in desktop MCP inspects an actual Windows application, edits a field, invokes a button, and verifies new UI state", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "tb-uia-")),
    title = "ThreeBody MCP Fixture " + randomUUID();
  const powershell = join(
    process.env.SystemRoot,
    "System32/WindowsPowerShell/v1.0/powershell.exe",
  );
  const script = `Add-Type -AssemblyName System.Windows.Forms;$f=New-Object Windows.Forms.Form;$f.Text='${title}';$f.Width=400;$f.Height=220;$i=New-Object Windows.Forms.TextBox;$i.Name='InputBox';$i.Top=20;$i.Left=20;$i.Width=300;$b=New-Object Windows.Forms.Button;$b.Text='Apply fixture';$b.Top=65;$b.Left=20;$l=New-Object Windows.Forms.Label;$l.Text='Waiting fixture';$l.Top=110;$l.Left=20;$l.Width=350;$b.Add_Click({$l.Text='Applied: '+$i.Text});$f.Controls.AddRange(@($i,$b,$l));[Windows.Forms.Application]::Run($f)`;
  const child = spawn(
    powershell,
    [
      "-NoProfile",
      "-STA",
      "-WindowStyle",
      "Hidden",
      "-EncodedCommand",
      Buffer.from(script, "utf16le").toString("base64"),
    ],
    { windowsHide: false, stdio: ["ignore", "ignore", "pipe"] },
  );
  let diagnostic = "";
  child.stderr.on("data", (b) => {
    diagnostic += b.toString().slice(0, 4000);
  });
  t.after(async () => {
    child.kill();
    await rm(dir, { recursive: true, force: true });
  });
  const server = resolve("desktop/windows-mcp.ps1").replaceAll("'", "''");
  const call = async (name, input) => {
    const r = await runApprovedCommand({
      program: powershell,
      args: [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `& ([ScriptBlock]::Create([IO.File]::ReadAllText('${server}')))`,
      ],
      cwd: dir,
      dataDir: dir,
      mcp: { method: "tools/call", params: { name, arguments: input } },
    });
    assert.equal(r.exitCode, 0);
    assert.equal(r.outputLimit, false);
    const result = JSON.parse(r.stdout);
    assert.equal(result.isError, false);
    return JSON.parse(result.content[0].text);
  };
  let window;
  let windowCount = 0;
  for (let i = 0; i < 8 && !window; i++) {
    await new Promise((r) => setTimeout(r, 400));
    const list = await call("list_windows", {});
    windowCount = list.windows.length;
    window = list.windows.find((w) => w.name === title);
  }
  assert.ok(
    window,
    "fixture visible; windows=" +
      windowCount +
      "; child exit=" +
      child.exitCode +
      "; " +
      diagnostic,
  );
  const inspected = await call("inspect_window", { handle: window.handle });
  const field = inspected.elements.find(
      (e) => e.type === "ControlType.Edit" || e.className.includes(".EDIT."),
    ),
    button = inspected.elements.find((e) => e.name === "Apply fixture");
  assert.ok(field, JSON.stringify(inspected));
  assert.ok(button, JSON.stringify(inspected));
  await call("set_value", {
    handle: window.handle,
    elementId: field.id,
    value: "MCP_UI_OK",
  });
  const clicked = await call("invoke_element", {
    handle: window.handle,
    elementId: button.id,
  });
  assert.ok(
    clicked.observation.elements.some((e) => e.name === "Applied: MCP_UI_OK"),
  );
});
