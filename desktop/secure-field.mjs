import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

// Dedicated stdin transport: no private input in argv, disk specs, shell
// interpolation, tool observations, model output or exception messages.
export function secureField(request, signal) {
  if (process.platform !== "win32") return Promise.resolve(null);
  const program = join(
    process.env.SystemRoot || "C:\\Windows",
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );
  const helper = fileURLToPath(new URL("./secure-field.ps1", import.meta.url));
  const script =
    "& ([ScriptBlock]::Create([IO.File]::ReadAllText('" +
    helper.replaceAll("'", "''") +
    "')))";
  return new Promise((resolve, reject) => {
    const child = execFile(
      program,
      [
        "-NoProfile",
        "-NonInteractive",
        "-EncodedCommand",
        Buffer.from(script, "utf16le").toString("base64"),
      ],
      {
        timeout: 20000,
        maxBuffer: 850000,
        windowsHide: true,
        signal,
        shell: false,
        encoding: "utf8",
      },
      (error, stdout) => {
        if (!error) {
          try {
            return resolve(JSON.parse(stdout.replace(/^\uFEFF/, "").trim()));
          } catch {}
        }
        if (request.mode === "fill") reject(Error("MCP_OUTCOME_UNKNOWN"));
        else resolve(null);
      },
    );
    child.stdin.on("error", () => {});
    child.stdin.end(JSON.stringify(request) + "\n", "utf8");
  });
}
