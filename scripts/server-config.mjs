import { mkdir, writeFile, access, realpath } from "node:fs/promises";
import { join, resolve, isAbsolute } from "node:path";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { privateVerificationDirectory } from "../runner/verification-snapshot.mjs";

export async function generateServerConfig({
  directory,
  domain,
  secureDirectory = privateVerificationDirectory,
}) {
  if (
    !isAbsolute(directory || "") ||
    !/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(
      domain || "",
    )
  )
    throw new Error(
      "An absolute configuration directory and a plain DNS domain are required",
    );
  directory = resolve(directory);
  const names = [
    "setup-token",
    "three-body.env",
    "Caddyfile",
    "three-body.service",
  ];
  await mkdir(directory, { recursive: true, mode: 0o700 });
  if ((await realpath(directory)) !== directory)
    throw new Error(
      "Configuration directory cannot contain symbolic links or junctions",
    );
  for (const name of names) {
    try {
      await access(join(directory, name));
    } catch (error) {
      if (error.code === "ENOENT") continue;
      throw error;
    }
    throw new Error(
      "Configuration already exists; existing files will not be overwritten",
    );
  }
  await secureDirectory(directory);
  const contents = {
    "setup-token": randomBytes(32).toString("base64url") + "\n",
    "three-body.env": [
      "# Complete SMTP settings before starting. Never commit or share this file.",
      "TB_MODE=server",
      "TB_BIND_HOST=127.0.0.1",
      "TB_PORT=4318",
      "TB_PUBLIC_ORIGIN=https://" + domain.toLowerCase(),
      "TB_DATA_DIR=/var/lib/three-body",
      "TB_MAX_CONCURRENT=3",
      "TB_SETUP_TOKEN_FILE=/etc/three-body/setup-token",
      "TB_SMTP_HOST=",
      "TB_SMTP_PORT=465",
      "TB_SMTP_FROM=",
      "TB_SMTP_USER=",
      "TB_SMTP_PASSWORD=",
      "# Aliyun requires an existing approved mail ledger; never reset it without checking free quota.",
      "# TB_MAIL_BUDGET_FILE=/var/lib/three-body/mail-budget.sqlite",
      "# Optional: copy only the PUBLIC backup key here, mode 0600. Keep recovery keys offline.",
      "# TB_BACKUP_PUBLIC_KEY_FILE=/etc/three-body/backup-encryption.public.pem",
      "# TB_BACKUP_CLOUD_CONFIG=/etc/three-body/backup-cloud.json",
      "# TB_BACKUP_MAX_BYTES=536870912",
      "",
    ].join("\n"),
    Caddyfile: `${domain.toLowerCase()} {\n  encode zstd gzip\n  request_body {\n    max_size 24MB\n  }\n  reverse_proxy 127.0.0.1:4318 {\n    flush_interval -1\n  }\n}\n`,
    "three-body.service": `[Unit]\nDescription=Qianji coordinator\nAfter=network-online.target\nWants=network-online.target\n\n[Service]\nType=simple\nUser=three-body\nGroup=three-body\nWorkingDirectory=/opt/three-body/current\nEnvironmentFile=/etc/three-body/three-body.env\nExecStart=/usr/bin/node server/index.mjs\nRestart=on-failure\nRestartSec=5\nTimeoutStopSec=45\nStateDirectory=three-body\nStateDirectoryMode=0700\nUMask=0077\nNoNewPrivileges=yes\nPrivateTmp=yes\nProtectSystem=strict\nProtectHome=yes\nReadWritePaths=/var/lib/three-body\nRestrictSUIDSGID=yes\nLockPersonality=yes\nRestrictAddressFamilies=AF_UNIX AF_INET AF_INET6\nTasksMax=64\nMemoryMax=768M\n\n[Install]\nWantedBy=multi-user.target\n`,
  };
  for (const name of names)
    await writeFile(join(directory, name), contents[name], {
      flag: "wx",
      mode: 0o600,
    });
  return {
    directory,
    files: names,
    instructions:
      "Complete SMTP settings, install the reviewed templates, and keep the setup token private. No services have been started.",
  };
}
if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const args = process.argv.slice(2);
  if (args.length !== 4 || args[0] !== "--directory" || args[2] !== "--domain")
    throw new Error(
      "Usage: node scripts/server-config.mjs --directory ABSOLUTE_PATH --domain example.com",
    );
  console.log(
    JSON.stringify(
      await generateServerConfig({ directory: args[1], domain: args[3] }),
    ),
  );
}
