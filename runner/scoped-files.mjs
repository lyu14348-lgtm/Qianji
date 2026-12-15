import {
  lstat,
  realpath,
  readFile,
  writeFile,
  open,
  mkdir,
  readdir,
  rename,
  unlink,
} from "node:fs/promises";
import { resolve, relative, sep, dirname, win32, posix, join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
export const fileHash = (bytes) =>
  createHash("sha256").update(bytes).digest("hex");
const inside = (root, path) => {
  const part = relative(root, path);
  return (
    part === "" ||
    (!part.startsWith(".." + sep) &&
      part !== ".." &&
      !win32.isAbsolute(part) &&
      !posix.isAbsolute(part))
  );
};
const forbidden =
  /^(?:\.env(?:\..*)?|\.git|\.codex|\.ssh|\.aws|\.azure|\.kube|\.npmrc|\.pypirc|credentials(?:\..*)?|.*\.(?:pem|p12|pfx|key|keystore))$/i;
export async function createScopedFiles({ root, recoveryDir, identity }) {
  root = await realpath(root);
  const current = await lstat(root, { bigint: true });
  if (
    !current.isDirectory() ||
    !identity ||
    String(current.dev) !== String(identity.dev) ||
    String(current.ino) !== String(identity.ino)
  )
    throw Error("WORKSPACE_CHANGED");
  async function path(value, { missing = false } = {}) {
    if (
      typeof value !== "string" ||
      value.length > 1024 ||
      /[\x00-\x1f:]/.test(value) ||
      win32.isAbsolute(value) ||
      posix.isAbsolute(value)
    )
      throw Error("PATH_OUTSIDE_WORKSPACE");
    const parts = value
      .replaceAll("\\", "/")
      .split("/")
      .filter((x) => x && x !== ".");
    if (
      parts.some(
        (x) =>
          x === ".." ||
          forbidden.test(x) ||
          /[. ]$/.test(x) ||
          /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(x),
      )
    )
      throw Error("PATH_FORBIDDEN");
    let target = root;
    for (let i = 0; i < parts.length; i++) {
      target = join(target, parts[i]);
      try {
        const st = await lstat(target);
        if (st.isSymbolicLink() || (!st.isDirectory() && st.nlink > 1))
          throw Error("LINK_FORBIDDEN");
        if (!inside(root, await realpath(target)))
          throw Error("PATH_OUTSIDE_WORKSPACE");
      } catch (e) {
        if (e.code === "ENOENT" && missing) break;
        throw e;
      }
    }
    target = resolve(root, ...parts);
    if (!inside(root, target)) throw Error("PATH_OUTSIDE_WORKSPACE");
    return target;
  }
  async function read(value, offset = 0, limit = 4000) {
    const target = await path(value),
      file = await open(target, "r");
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.nlink > 1 || stat.size > 524288)
        throw Error("FILE_NOT_READABLE");
      const bytes = await file.readFile();
      if (bytes.includes(0)) throw Error("BINARY_FILE_UNSUPPORTED");
      const text = bytes.toString("utf8");
      if (
        !Number.isInteger(offset) ||
        offset < 0 ||
        !Number.isInteger(limit) ||
        limit < 1 ||
        limit > 4000
      )
        throw Error("READ_RANGE_INVALID");
      return {
        path: value,
        content: text.slice(offset, offset + limit),
        offset,
        nextOffset: Math.min(text.length, offset + limit),
        complete: offset + limit >= text.length,
        sha256: fileHash(bytes),
      };
    } finally {
      await file.close();
    }
  }
  async function list(value = ".") {
    const target = await path(value),
      items = await readdir(target, { withFileTypes: true });
    return items
      .filter((x) => !forbidden.test(x.name) && !x.isSymbolicLink())
      .slice(0, 200)
      .map((x) => ({
        name: x.name,
        kind: x.isDirectory() ? "directory" : "file",
      }));
  }
  async function write(value, content, expectedHash) {
    if (
      typeof content !== "string" ||
      Buffer.byteLength(content) > 524288 ||
      !(expectedHash === "absent" || /^[a-f0-9]{64}$/.test(expectedHash))
    )
      throw Error("WRITE_INVALID");
    const target = await path(value, { missing: true });
    if (target === root) throw Error("WRITE_INVALID");
    let previous = null;
    try {
      previous = await readFile(await path(value));
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
    }
    if ((previous ? fileHash(previous) : "absent") !== expectedHash)
      throw Error("FILE_CHANGED");
    const parents = relative(root, dirname(target)).split(sep).filter(Boolean);
    let current = root;
    for (const name of parents) {
      current = join(current, name);
      await mkdir(current, { recursive: false }).catch((e) => {
        if (e.code !== "EEXIST") throw e;
      });
      const st = await lstat(current);
      if (!st.isDirectory() || st.isSymbolicLink())
        throw Error("LINK_FORBIDDEN");
    }
    await path(value, { missing: true });
    if (previous) {
      await mkdir(recoveryDir, { recursive: true });
      await writeFile(
        join(recoveryDir, randomUUID() + ".json"),
        JSON.stringify({
          path: value,
          content: previous.toString("base64"),
          sha256: fileHash(previous),
          created: new Date().toISOString(),
        }),
        { flag: "wx", mode: 0o600 },
      );
    }
    const temp = join(dirname(target), ".threebody-write-" + randomUUID());
    try {
      await writeFile(temp, content, { flag: "wx", mode: 0o600 });
      await path(value, { missing: true });
      let latest = null;
      try {
        latest = await readFile(target);
      } catch (e) {
        if (e.code !== "ENOENT") throw e;
      }
      if ((latest ? fileHash(latest) : "absent") !== expectedHash)
        throw Error("FILE_CHANGED");
      await rename(temp, target);
    } finally {
      await unlink(temp).catch(() => {});
    }
    return {
      path: value,
      sha256: fileHash(Buffer.from(content)),
      bytes: Buffer.byteLength(content),
    };
  }
  return { path, read, list, write, root };
}
