import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { realpath, lstat } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { resolve, join, relative, isAbsolute } from "node:path";

export async function buildDeskTap(folder) {
  const root = await realpath(fileURLToPath(new URL("../", import.meta.url)));
  const destination = await realpath(folder);
  const rel = relative(root, destination).replaceAll("\\", "/");
  if (
    process.platform !== "win32" ||
    !isAbsolute(folder) ||
    destination !== resolve(folder) ||
    !/^\.cache\/desktop-stage-[a-zA-Z0-9_-]+\/desktop$/.test(rel)
  ) {
    throw Error("Expected a fresh Windows desktop staging folder");
  }
  const out = join(destination, "ThreeBodyDeskTap.exe");
  if (
    await lstat(out).catch((e) => {
      if (e.code !== "ENOENT") throw e;
    })
  )
    throw Error("Use a new desktop stage");
  const fx = join(
    process.env.SystemRoot || "C:\\Windows",
    "Microsoft.NET",
    "Framework64",
    "v4.0.30319",
  );
  await promisify(execFile)(
    join(fx, "csc.exe"),
    [
      "/nologo",
      "/noconfig",
      "/target:exe",
      "/optimize+",
      "/platform:x64",
      "/out:" + out,
      "/reference:" + join(fx, "System.dll"),
      ...["WindowsBase", "UIAutomationClient", "UIAutomationTypes"].map(
        (lib) => "/reference:" + join(fx, "WPF", lib + ".dll"),
      ),
      join(root, "desktop", "DeskTap.cs"),
    ],
    { cwd: destination, shell: false, windowsHide: true, timeout: 30000 },
  );
  if (!(await lstat(out)).isFile()) throw Error("Desktop tap helper not built");
  return out;
}
