import { readdir, readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { join } from "node:path";
const omitted = new Set(["build", ".hvigor", "oh_modules", ".git"]);
export async function harmonySources(root = "harmony") {
  const files = [];
  async function visit(directory) {
    for (const entry of (
      await readdir(directory, { withFileTypes: true })
    ).sort((a, b) => a.name.localeCompare(b.name, "en"))) {
      if (
        omitted.has(entry.name) ||
        (entry.name.startsWith(".") && entry.name !== ".gitignore") ||
        /^(local\.properties|.*\.(p12|cer|p7b|pem|key|jks|keystore)|signing-config\..*\.json)$/.test(
          entry.name,
        )
      )
        continue;
      const path = join(directory, entry.name);
      if (entry.isSymbolicLink())
        throw new Error("Harmony source must not contain symbolic links");
      if (entry.isDirectory()) await visit(path);
      else if (entry.isFile()) files.push(path);
    }
  }
  await visit(root);
  return files;
}
export async function harmonyFingerprint() {
  const hash = createHash("sha256");
  for (const path of await harmonySources()) {
    hash.update(path.replaceAll("\\", "/") + "\0");
    hash.update(await readFile(path));
  }
  return hash.digest("hex");
}
