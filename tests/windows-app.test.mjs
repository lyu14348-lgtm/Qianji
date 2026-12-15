import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  computerTools,
  InvalidComputerArguments,
} from "../runner/computer-tools.mjs";

function selection(launchOnly, mcp = true) {
  return computerTools({
    launchOnly,
    permissions: { mcp, read: true, execute: true },
    capabilities: [
      "list_files",
      "run_command",
      "mcp_list_tools",
      "mcp_call_tool",
      "ask_user",
      "send_private_message",
    ],
    handoffKinds: ["question", "confirm"],
    mcpServers: [
      {
        program: "three-body:windows",
        tools: ["open_url", "launch_app", "list_windows", "inspect_window"],
      },
    ],
  });
}
test("single launches expose only the approved Windows tool, without granting any other right", () => {
  for (const [mode, expected] of [
    ["app", "three_body_launch_app"],
    ["browser", "three_body_open_url"],
  ]) {
    assert.deepEqual(
      selection(mode).dynamicTools.map((t) => t.name),
      [expected],
    );
    assert.deepEqual(selection(mode, false).dynamicTools, []);
    assert.throws(
      () =>
        selection(mode).toAction({ tool: "three_body_run_command", args: {} }),
      /OPERATION_NOT_GRANTED/,
    );
  }
  assert.ok(
    selection().dynamicTools.some((t) => t.name === "three_body_list_windows"),
  );
});

test("the Windows app tool accepts only named built-ins without arguments or executable paths", () => {
  const tools = selection("app");
  const convert = (args) =>
    tools.toAction({ tool: "three_body_launch_app", args });
  for (const app of ["calculator", "notepad"]) {
    assert.deepEqual(convert({ app }), {
      action: "mcp_call_tool",
      program: "three-body:windows",
      args: [],
      cwd: ".",
      tool: "launch_app",
      input: JSON.stringify({ app }),
    });
  }
  for (const args of [
    { app: "notepad.exe" },
    { app: "calculator", args: ["test"] },
    { app: "notepad", path: "a.txt" },
    { app: ["notepad"] },
    { app: "Calculator" },
    null,
  ])
    assert.throws(() => convert(args), InvalidComputerArguments);
});

if (process.platform === "win32")
  test("the built-in Windows MCP rejects generic requests for arbitrary app names and parameters", async () => {
    const script = `$ErrorActionPreference='Stop'
    $src=[IO.File]::ReadAllText((Resolve-Path desktop/windows-mcp.ps1))
    . ([ScriptBlock]::Create($src.Substring(0,$src.IndexOf('while($null -ne ($line='))))
    $names=@($tools | Where-Object {$_.name -eq 'launch_app'})
    function Get-VerifiedAppWindows {throw 'must not launch'}
    if($names.Count -ne 1 -or $names[0].inputSchema.additionalProperties){throw 'schema'}
    foreach($sample in @('{"app":"notepad.exe"}','{"app":"calculator","args":[]}','{"app":["notepad"]}','{"app":"notepad","path":"a.txt"}','{"app":"calculator "}','{"app":"Calculator"}','{"app":"calculator\\u0000"}','{}')){
      try {Tool 'launch_app' ($sample|ConvertFrom-Json);throw 'unexpected success'}
      catch {if($_.Exception.Message -ne 'INVALID_APP'){throw}}
    }
    foreach($sample in @('{"app":"calculator"}','{"app":"notepad"}')){
      try {Tool 'launch_app' ($sample|ConvertFrom-Json);throw 'unexpected success'}
      catch {if($_.Exception.Message -ne 'must not launch'){throw}}
    }
    'validated'`;
    const result = await promisify(execFile)(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-EncodedCommand",
        Buffer.from(script, "utf16le").toString("base64"),
      ],
      { windowsHide: true },
    );
    assert.equal(result.stdout.trim(), "validated");
  });
