import {
  mkdir,
  readdir,
  lstat,
  realpath,
  open,
  writeFile,
  rm,
} from "node:fs/promises";
import { join, resolve, dirname, relative, sep } from "node:path";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  digest,
  within,
  relativeArtifact,
  normalizeVerificationProfile,
} from "./verification-profile.mjs";
const execute = promisify(execFile);
const banned = (name) =>
  /^\.(git|codex|agents|aws|ssh|env(?:\..*)?)$/i.test(name) ||
  /\.(p12|p7b|pem|key|keystore|dpapi)$/i.test(name) ||
  ["node_modules", "auth.json", "device.json"].includes(name.toLowerCase());
const fail = (code) => {
  throw Object.assign(new Error(code), { code });
};
export async function privateVerificationDirectory(path) {
  if (dirname(resolve(path)) === resolve(path))
    fail("VERIFICATION_PRIVATE_ROOT_INVALID");
  await mkdir(path, { recursive: true, mode: 0o700 });
  if (await realpath(path) !== resolve(path)) fail("VERIFICATION_PRIVATE_ROOT_LINK_FORBIDDEN");
  if (process.platform === "win32") {
    const system = join(process.env.SystemRoot || "C:\\Windows", "System32");
    const encoded = Buffer.from(resolve(path), "utf8").toString("base64");
    const script = `$ErrorActionPreference='Stop';$tbDir=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encoded}'));$tbSid=[Security.Principal.WindowsIdentity]::GetCurrent().User;$tbAcl=New-Object Security.AccessControl.DirectorySecurity;$tbAcl.SetOwner($tbSid);$tbAcl.SetAccessRuleProtection($true,$false);$tbAcl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($tbSid,'FullControl','ContainerInherit,ObjectInherit','None','Allow')));$tbSystem=New-Object Security.Principal.SecurityIdentifier('S-1-5-18');$tbAcl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($tbSystem,'FullControl','ContainerInherit,ObjectInherit','None','Allow')));[IO.Directory]::SetAccessControl($tbDir,$tbAcl)`;
    await execute(
      join(system, "WindowsPowerShell", "v1.0", "powershell.exe"),
      ["-NoProfile", "-NonInteractive", "-Command", script],
      { windowsHide: true, shell: false, timeout: 5000 },
    );
  }
}
async function readStable(
  path,
  { maxBytes, singleLink = true, expected } = {},
) {
  const before = expected || (await lstat(path));
  if (
    !before.isFile() ||
    before.isSymbolicLink() ||
    (singleLink && before.nlink !== 1) ||
    before.size > maxBytes
  )
    fail("VERIFICATION_SOURCE_UNSAFE");
  const file = await open(path, "r");
  try {
    const actual = await file.stat();
    if (
      actual.dev !== before.dev ||
      actual.ino !== before.ino ||
      actual.size !== before.size ||
      !actual.isFile()
    )
      fail("VERIFICATION_SOURCE_CHANGED");
    const bytes = await file.readFile();
    const after = await file.stat();
    if (
      bytes.length > maxBytes ||
      after.size !== actual.size ||
      after.mtimeMs !== actual.mtimeMs ||
      after.ctimeMs !== actual.ctimeMs
    )
      fail("VERIFICATION_SOURCE_CHANGED");
    const current = await lstat(path);
    if (
      current.dev !== actual.dev ||
      current.ino !== actual.ino ||
      current.isSymbolicLink()
    )
      fail("VERIFICATION_SOURCE_CHANGED");
    return bytes;
  } finally {
    await file.close();
  }
}
export async function createVerificationSnapshot({
  workspace,
  stateRoot,
  profile,
  secureDirectory = privateVerificationDirectory,
  signal,
}) {
  profile = normalizeVerificationProfile(profile);
  workspace = await realpath(workspace);
  stateRoot = resolve(stateRoot);
  if (within(workspace, stateRoot) || within(stateRoot, workspace))
    fail("VERIFICATION_ROOT_OVERLAP");
  await secureDirectory(stateRoot);
  if (
    resolve(await realpath(stateRoot)).toLowerCase() !== stateRoot.toLowerCase()
  )
    fail("VERIFICATION_PRIVATE_ROOT_CHANGED");
  const directory = join(stateRoot, "snapshot-" + randomUUID()),
    snapshot = join(directory, "input"),
    scratch = join(directory, "scratch");
  await mkdir(snapshot, { recursive: true, mode: 0o700 });
  await mkdir(scratch, { mode: 0o700 });
  let size = 0;
  const entries = [],
    seen = new Map();
  const check = () => {
    if (signal?.aborted) fail("VERIFICATION_ABORTED");
  };
  async function visit(path) {
    check();
    const lexical = relative(workspace, path).split(sep).join("/");
    if (!within(workspace, path)) fail("VERIFICATION_PATH_ESCAPE");
    if (lexical.split("/").some(banned)) return;
    const info = await lstat(path);
    if (info.isSymbolicLink()) fail("VERIFICATION_SYMLINK_FORBIDDEN");
    const canonical = await realpath(path);
    if (
      !within(workspace, canonical) ||
      resolve(canonical).toLowerCase() !== resolve(path).toLowerCase()
    )
      fail("VERIFICATION_SOURCE_CHANGED");
    if (info.isDirectory()) {
      for (const name of (await readdir(path)).sort())
        await visit(join(path, name));
      return;
    }
    if (!info.isFile()) fail("VERIFICATION_SOURCE_UNSAFE");
    relativeArtifact(lexical);
    const key = lexical.toLowerCase();
    if (seen.has(key)) {
      if (seen.get(key) !== lexical) fail("VERIFICATION_CASE_COLLISION");
      return;
    }
    seen.set(key, lexical);
    if (
      entries.length >= profile.maxFiles ||
      size + info.size > profile.maxBytes
    )
      fail("VERIFICATION_SNAPSHOT_LIMIT");
    const bytes = await readStable(path, {
      maxBytes: profile.maxBytes - size,
      expected: info,
    });
    size += bytes.length;
    const destination = join(snapshot, lexical);
    await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
    await writeFile(destination, bytes, { flag: "wx", mode: 0o400 });
    entries.push({ path: lexical, bytes: bytes.length, sha256: digest(bytes) });
  }
  try {
    for (const source of profile.sources) {
      if (source.split("/").some(banned)) fail("VERIFICATION_SOURCE_FORBIDDEN");
      await visit(resolve(workspace, source));
    }
    if (!entries.length) fail("VERIFICATION_SNAPSHOT_EMPTY");
    entries.sort((a, b) => a.path.localeCompare(b.path, "en"));
    const subjectHash = digest(JSON.stringify(entries));
    await writeFile(
      join(directory, "manifest.json"),
      JSON.stringify({ subjectHash, files: entries }, null, 2),
      { flag: "wx", mode: 0o600 },
    );
    return {
      directory,
      snapshot,
      scratch,
      subjectHash,
      files: entries,
      bytes: size,
    };
  } catch (error) {
    // This exact generated child is the only cleanup target; never follow an arbitrary path.
    if (
      dirname(directory) === stateRoot &&
      /^snapshot-[a-f0-9-]{36}$/.test(directory.slice(stateRoot.length + 1))
    )
      await rm(directory, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}
export async function inspectSnapshotArtifact(snapshot, check) {
  const path = resolve(snapshot, check.path);
  if (!within(snapshot, path)) fail("VERIFICATION_PATH_ESCAPE");
  for (
    let current = path;
    within(snapshot, current) && current !== snapshot;
    current = dirname(current)
  ) {
    if ((await lstat(current)).isSymbolicLink())
      fail("VERIFICATION_SYMLINK_FORBIDDEN");
  }
  const bytes = await readStable(path, { maxBytes: check.maxBytes });
  const sha256 = digest(bytes);
  return {
    passed:
      bytes.length >= check.minBytes &&
      (!check.sha256 || check.sha256 === sha256),
    sha256,
    bytes: bytes.length,
  };
}
export async function verifySnapshotIntegrity(snapshot, signal) {
  const expected = new Map(snapshot.files.map((file) => [file.path, file]));
  let count = 0;
  async function visit(directory) {
    if (signal?.aborted) fail("VERIFICATION_ABORTED");
    for (const name of await readdir(directory)) {
      const path = join(directory, name),
        info = await lstat(path);
      if (info.isSymbolicLink()) fail("VERIFICATION_SNAPSHOT_CHANGED");
      if (info.isDirectory()) {
        await visit(path);
        continue;
      }
      const key = relative(snapshot.snapshot, path).split(sep).join("/"),
        entry = expected.get(key);
      if (!entry || !info.isFile()) fail("VERIFICATION_SNAPSHOT_CHANGED");
      const bytes = await readStable(path, {
        maxBytes: entry.bytes,
        expected: info,
      });
      if (bytes.length !== entry.bytes || digest(bytes) !== entry.sha256)
        fail("VERIFICATION_SNAPSHOT_CHANGED");
      count++;
    }
  }
  await visit(snapshot.snapshot);
  if (count !== expected.size) fail("VERIFICATION_SNAPSHOT_CHANGED");
}
