import { readFile, readdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { harmonySources } from "./harmony-source.mjs";
export async function sourceFingerprint() {
  const hash = createHash("sha256");
  async function visit(path) {
    for (const item of (await readdir(path, { withFileTypes: true })).sort(
      (a, b) => a.name.localeCompare(b.name, "en"),
    )) {
      const child = join(path, item.name);
      if (item.isDirectory()) await visit(child);
      else {
        hash.update(child.replaceAll("\\", "/") + "\0");
        hash.update(await readFile(child));
      }
    }
  }
  for (const path of [
    "src",
    "server",
    "runner",
    "desktop",
    "public",
    "scripts",
    "tests",
    "dist",
  ])
    await visit(path);
  for (const path of await harmonySources()) {
    hash.update(path.replaceAll("\\", "/") + "\0");
    hash.update(await readFile(path));
  }
  for (const path of [
    "package.json",
    "package-lock.json",
    "tsconfig.json",
    "playwright.config.ts",
    "vite.config.ts",
    "index.html",
  ]) {
    hash.update(path + "\0");
    hash.update(await readFile(path));
  }
  return hash.digest("hex");
}
