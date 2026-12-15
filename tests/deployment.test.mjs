import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtemp,
  readFile,
  writeFile,
  mkdir,
  chmod,
  rm,
  symlink,
  readdir,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { generateServerConfig } from "../scripts/server-config.mjs";
import {
  readDeploymentConfig,
  matchesSetupToken,
} from "../server/deployment.mjs";
import { createApplication } from "../server/index.mjs";
import { listenFixture } from "./fixtures/http.mjs";

async function directory(t) {
  const path = await mkdtemp(join(tmpdir(), "three-body-deploy-code-"));
  t.after(() => rm(path, { recursive: true, force: true }));
  return path;
}
const secureDirectory = (path) => mkdir(path, { recursive: true, mode: 0o700 });
test("server templates are private, deterministic except the token, and never overwrite configuration", async (t) => {
  const dir = await directory(t),
    result = await generateServerConfig({
      directory: dir,
      domain: "test.example.com",
      secureDirectory,
    });
  assert.equal(result.files.length, 4);
  assert.ok(
    !JSON.stringify(result).includes(
      await readFile(join(dir, "setup-token"), "utf8"),
    ),
  );
  assert.match(
    await readFile(join(dir, "Caddyfile"), "utf8"),
    /test\.example\.com/,
  );
  const service = await readFile(join(dir, "three-body.service"), "utf8");
  assert.match(service, /User=three-body/);
  assert.match(service, /ProtectSystem=strict/);
  assert.match(service, /StateDirectory=three-body/);
  await assert.rejects(
    () =>
      generateServerConfig({
        directory: dir,
        domain: "test.example.com",
        secureDirectory,
      }),
    /already exists/,
  );
  const target = join(dir, "outside"),
    redirect = join(dir, "redirect");
  await mkdir(target);
  await symlink(
    target,
    redirect,
    process.platform === "win32" ? "junction" : "dir",
  );
  await assert.rejects(
    () =>
      generateServerConfig({
        directory: redirect,
        domain: "test.example.com",
        secureDirectory,
      }),
    /symbolic links or junctions/,
  );
  assert.deepEqual(await readdir(target), []);
  for (const domain of [
    "https://test.example.com",
    "test.example.com\nadmin off",
    "../../x",
    "127.0.0.1",
  ])
    await assert.rejects(
      () => generateServerConfig({ directory: dir, domain, secureDirectory }),
      /plain DNS domain/,
    );
});
test("server preflight denies missing TLS, public listeners, mail and invalid private token files", async (t) => {
  const dir = await directory(t),
    file = join(dir, "setup-token"),
    token = randomBytes(32).toString("base64url");
  await writeFile(file, token, { mode: 0o600 });
  const env = {
    TB_MODE: "server",
    TB_PUBLIC_ORIGIN: "https://test.example.com",
    TB_SETUP_TOKEN_FILE: file,
    TB_SMTP_HOST: "smtp.example.com",
    TB_SMTP_FROM: "test@example.com",
    TB_SMTP_USER: "fixture",
    TB_SMTP_PASSWORD: "FAKE_FIXTURE_PASSWORD",
  };
  assert.equal((await readDeploymentConfig(env)).setupToken, token);
  assert.ok(matchesSetupToken(token, token));
  assert.equal(matchesSetupToken(token, "wrong"), false);
  for (const override of [
    { TB_PUBLIC_ORIGIN: "http://127.0.0.1:4318" },
    { TB_BIND_HOST: "0.0.0.0" },
    { TB_SMTP_PASSWORD: "" },
    { TB_SETUP_TOKEN_FILE: "relative" },
  ])
    await assert.rejects(() => readDeploymentConfig({ ...env, ...override }));
  await writeFile(file, "invalid");
  await assert.rejects(() => readDeploymentConfig(env), /invalid/);
  if (process.platform !== "win32") {
    await writeFile(file, token);
    await chmod(file, 0o644);
    await assert.rejects(() => readDeploymentConfig(env), /private regular/);
  }
});
test("initial server ownership and signup emails require the deployment token but normal login does not", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "three-body-deploy-code-")),
    token = randomBytes(32).toString("base64url");
  let mails = 0;
  const app = createApplication({
    dataDir: dir,
    localDiscovery: false,
    requireEmailVerification: false,
    setupToken: token,
    sendMail: async () => {
      mails++;
    },
  });
  t.after(async () => {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  });
  const url = await listenFixture(app.server);
  const request = async (path, body) => {
    const res = await fetch(url + "/api" + path, {
      method: body ? "POST" : "GET",
      headers: {
        Origin: "http://127.0.0.1:4173",
        "X-TB-Request": "1",
        "Content-Type": "application/json",
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, data: await res.json() };
  };
  assert.equal((await request("/bootstrap")).data.setupTokenRequired, true);
  assert.equal(
    (await request("/setup", { name: "fixture", password: "Test123456" }))
      .status,
    403,
  );
  assert.equal(
    (
      await request("/auth/email/code", {
        email: "fixture@example.com",
        setupToken: "wrong",
      })
    ).status,
    403,
  );
  assert.equal(mails, 0);
  assert.equal(
    (
      await request("/auth/email/code", {
        email: "fixture@example.com",
        setupToken: token,
      })
    ).status,
    200,
  );
  assert.equal(mails, 1);
  assert.equal(
    (
      await request("/setup", {
        name: "fixture",
        password: "Test123456",
        setupToken: token,
      })
    ).status,
    201,
  );
  assert.equal((await request("/bootstrap")).data.setupTokenRequired, false);
  assert.equal(
    (await request("/login", { name: "fixture", password: "Test123456" }))
      .status,
    200,
  );
  assert.equal(
    (
      await request("/setup", {
        name: "other",
        password: "Test123456",
        setupToken: token,
      })
    ).status,
    409,
  );
});
