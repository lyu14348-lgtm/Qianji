import { execFile } from "node:child_process";
import { mkdir, readFile, open, rename, unlink } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { dirname } from "node:path";

async function dpapi(value, protect) {
  const expression = protect ? "Protect" : "Unprotect";
  const script = `Add-Type -AssemblyName System.Security; $inputBytes=[Convert]::FromBase64String([Console]::In.ReadToEnd()); $result=[System.Security.Cryptography.ProtectedData]::${expression}($inputBytes,$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser); [Console]::Out.Write([Convert]::ToBase64String($result))`;
  return new Promise((resolve, reject) => {
    const child = execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", script],
      { windowsHide: true, timeout: 10000, maxBuffer: 1024 * 1024 },
      (error, stdout) => {
        if (error) {
          reject(new Error("系统凭据保护失败，未写入明文令牌"));
          return;
        }
        try {
          resolve(Buffer.from(stdout.trim(), "base64"));
        } catch {
          reject(new Error("系统凭据保护结果无效"));
        }
      },
    );
    child.stdin.end(Buffer.from(value).toString("base64"));
  });
}
export async function saveDeviceConfig(path, value) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const raw = Buffer.from(JSON.stringify(value));
  const envelope =
    process.platform === "win32"
      ? {
          protection: "windows-dpapi-current-user",
          payload: (await dpapi(raw, true)).toString("base64"),
        }
      : { protection: "posix-user-file", payload: raw.toString("base64") };
  const temporary = path + "." + randomUUID() + ".tmp";
  let file;
  try {
    file = await open(temporary, "wx", 0o600);
    await file.writeFile(JSON.stringify(envelope));
    await file.sync();
    await file.close();
    file = null;
    await rename(temporary, path);
  } finally {
    await file?.close();
    await unlink(temporary).catch(() => {});
  }
}
export async function loadDeviceConfig(path) {
  const envelope = JSON.parse(await readFile(path, "utf8"));
  const raw = Buffer.from(envelope.payload, "base64");
  if (envelope.protection === "windows-dpapi-current-user") {
    if (process.platform !== "win32")
      throw new Error("此令牌只能由原Windows用户解密");
    return JSON.parse((await dpapi(raw, false)).toString());
  }
  if (envelope.protection !== "posix-user-file" || process.platform === "win32")
    throw new Error("凭据保护格式不适用于当前系统");
  return JSON.parse(raw.toString());
}
