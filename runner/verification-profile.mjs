import { createHash } from "node:crypto";
import { isAbsolute, resolve, relative, sep, dirname } from "node:path";
import { open, realpath, lstat } from "node:fs/promises";
export const VERIFICATION_REVISION = 1;
export const digest = (value) =>
  createHash("sha256").update(value).digest("hex");
const valid = (ok, code) => {
  if (!ok) throw Object.assign(new Error(code), { code });
};
export function within(root, path) {
  const part = relative(resolve(root), resolve(path));
  return (
    part === "" ||
    (!part.startsWith(".." + sep) && part !== ".." && !isAbsolute(part))
  );
}
export function relativeArtifact(value, { root = false } = {}) {
  valid(
    typeof value === "string" &&
      value.length > 0 &&
      value.length <= 500 &&
      !isAbsolute(value) &&
      !/[\x00-\x1f<>:"|?*]/.test(value),
    "VERIFICATION_PATH_INVALID",
  );
  const name = value.replaceAll("\\", "/");
  valid(
    !name.split("/").some((part) => part === ".." || part === "") &&
      (root || name !== "."),
    "VERIFICATION_PATH_INVALID",
  );
  return name;
}
export function normalizeVerificationProfile(input) {
  valid(
    input &&
      input.revision === VERIFICATION_REVISION &&
      typeof input.id === "string" &&
      /^[a-zA-Z0-9_-]{1,60}$/.test(input.id) &&
      typeof input.name === "string" &&
      input.name.trim().length > 0 &&
      input.name.length <= 100,
    "VERIFICATION_PROFILE_INVALID",
  );
  valid(
    Array.isArray(input.sources) &&
      input.sources.length > 0 &&
      input.sources.length <= 50 &&
      Array.isArray(input.checks) &&
      input.checks.length > 0 &&
      input.checks.length <= 30,
    "VERIFICATION_PROFILE_INVALID",
  );
  const maxBytes = input.maxBytes ?? 134217728,
    maxFiles = input.maxFiles ?? 5000,
    timeoutMs = input.timeoutMs ?? 120000;
  valid(
    Number.isSafeInteger(maxBytes) &&
      maxBytes >= 1 &&
      maxBytes <= 536870912 &&
      Number.isInteger(maxFiles) &&
      maxFiles >= 1 &&
      maxFiles <= 10000 &&
      Number.isInteger(timeoutMs) &&
      timeoutMs >= 1000 &&
      timeoutMs <= 600000,
    "VERIFICATION_LIMIT_INVALID",
  );
  const checks = input.checks.map((check) => {
    valid(
      check &&
        typeof check.id === "string" &&
        /^[a-zA-Z0-9_-]{1,60}$/.test(check.id) &&
        typeof check.name === "string" &&
        check.name.trim() &&
        check.name.length <= 120 &&
        ["test", "build", "artifact_check"].includes(check.kind),
      "VERIFICATION_CHECK_INVALID",
    );
    if (check.kind === "artifact_check") {
      valid(
        Number.isSafeInteger(check.minBytes) &&
          check.minBytes >= 1 &&
          Number.isSafeInteger(check.maxBytes) &&
          check.maxBytes >= check.minBytes &&
          check.maxBytes <= maxBytes &&
          (!check.sha256 || /^[a-f0-9]{64}$/.test(check.sha256)),
        "VERIFICATION_ARTIFACT_INVALID",
      );
      return {
        id: check.id,
        name: check.name,
        kind: check.kind,
        path: relativeArtifact(check.path),
        minBytes: check.minBytes,
        maxBytes: check.maxBytes,
        sha256: check.sha256 || null,
      };
    }
    valid(
      typeof check.executable === "string" &&
        isAbsolute(check.executable) &&
        /^[a-f0-9]{64}$/.test(check.executableHash) &&
        Array.isArray(check.args) &&
        check.args.length <= 80 &&
        check.args.every(
          (arg) =>
            typeof arg === "string" &&
            arg.length <= 2000 &&
            !arg.includes("\0") &&
            !/[{}]/.test(
              arg.replaceAll("{{snapshot}}", "").replaceAll("{{scratch}}", ""),
            ),
        ) &&
        Array.isArray(check.inputs) &&
        check.inputs.length > 0 &&
        check.inputs.length <= 50,
      "VERIFICATION_COMMAND_INVALID",
    );
    const inputs = check.inputs
      .map((file) => {
        valid(
          file &&
            typeof file.path === "string" &&
            isAbsolute(file.path) &&
            /^[a-f0-9]{64}$/.test(file.sha256),
          "VERIFICATION_TRUSTED_INPUT_INVALID",
        );
        return { path: resolve(file.path), sha256: file.sha256 };
      })
      .sort((a, b) => a.path.localeCompare(b.path, "en"));
    return {
      id: check.id,
      name: check.name,
      kind: check.kind,
      executable: resolve(check.executable),
      executableHash: check.executableHash,
      args: [...check.args],
      inputs,
    };
  });
  valid(
    new Set(checks.map((c) => c.id)).size === checks.length,
    "VERIFICATION_DUPLICATE_CHECK",
  );
  return {
    revision: VERIFICATION_REVISION,
    id: input.id,
    name: input.name,
    sources: [
      ...new Set(
        input.sources.map((path) => relativeArtifact(path, { root: true })),
      ),
    ].sort(),
    maxBytes,
    maxFiles,
    timeoutMs,
    checks,
  };
}
export function verificationProfileHash(profile) {
  return digest(JSON.stringify(normalizeVerificationProfile(profile)));
}
export function publicVerificationProfile(input) {
  const p = normalizeVerificationProfile(input);
  return {
    id: p.id,
    name: p.name,
    profileHash: verificationProfileHash(p),
    revision: p.revision,
    sources: p.sources,
    checks: p.checks.map((c) => ({ id: c.id, name: c.name, kind: c.kind })),
    timeoutMs: p.timeoutMs,
    maxBytes: p.maxBytes,
    maxFiles: p.maxFiles,
  };
}
export async function verificationFileHash(path, signal) {
  const before = await lstat(path);
  valid(
    before.isFile() && !before.isSymbolicLink(),
    "VERIFICATION_TRUSTED_PATH_CHANGED",
  );
  const file = await open(path, "r"),
    hash = createHash("sha256"),
    buffer = Buffer.alloc(65536);
  try {
    const start = await file.stat();
    valid(
      start.ino === before.ino && start.dev === before.dev,
      "VERIFICATION_TRUSTED_PATH_CHANGED",
    );
    for (;;) {
      valid(!signal?.aborted, "VERIFICATION_ABORTED");
      const { bytesRead } = await file.read(buffer, 0, buffer.length, null);
      if (!bytesRead) break;
      hash.update(buffer.subarray(0, bytesRead));
    }
    const end = await file.stat();
    valid(
      start.size === end.size &&
        start.mtimeMs === end.mtimeMs &&
        start.ctimeMs === end.ctimeMs,
      "VERIFICATION_TRUSTED_INPUT_CHANGED",
    );
    return hash.digest("hex");
  } finally {
    await file.close();
  }
}
export async function verifyTrustedInputs(profile, workspace, signal) {
  for (const check of profile.checks) {
    if (check.kind === "artifact_check") continue;
    for (const file of [
      { path: check.executable, sha256: check.executableHash },
      ...check.inputs,
    ]) {
      valid(
        !within(workspace, file.path),
        "VERIFICATION_INPUT_MUST_BE_OUTSIDE_WORKSPACE",
      );
      const actual = await realpath(file.path);
      valid(
        resolve(actual).toLowerCase() === resolve(file.path).toLowerCase() &&
          (await lstat(file.path)).isFile(),
        "VERIFICATION_TRUSTED_PATH_CHANGED",
      );
      valid(
        (await verificationFileHash(file.path, signal)) === file.sha256,
        "VERIFICATION_TRUSTED_INPUT_CHANGED",
      );
    }
    valid(
      !within(dirname(check.executable), workspace),
      "VERIFICATION_RUNTIME_SCOPE_TOO_BROAD",
    );
  }
}
