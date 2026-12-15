import { generateKeyPair } from "node:crypto";
import { promisify } from "node:util";
import { writeFile, lstat } from "node:fs/promises";
import { isAbsolute, join, resolve, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { Writable } from "node:stream";
import { createInterface } from "node:readline/promises";
import { privateVerificationDirectory } from "../runner/verification-snapshot.mjs";
import { backupPublicKey } from "../server/backup-archive.mjs";
const generate = promisify(generateKeyPair);
export async function hiddenQuestion(prompt) {
  if (!process.stdin.isTTY || !process.stdout.isTTY)
    throw new Error("A private interactive terminal is required");
  const sink = new Writable({
    write(_chunk, _encoding, callback) {
      callback();
    },
  });
  const terminal = createInterface({
    input: process.stdin,
    output: sink,
    terminal: true,
  });
  process.stdout.write(prompt);
  try {
    return await terminal.question("");
  } finally {
    terminal.close();
    process.stdout.write("\n");
  }
}
export async function generateBackupKeys({
  directory,
  passphrase,
  secureDirectory = privateVerificationDirectory,
}) {
  if (
    !isAbsolute(directory || "") ||
    typeof passphrase !== "string" ||
    passphrase.length < 16 ||
    passphrase.length > 256
  )
    throw new Error(
      "Use an absolute private directory and a recovery passphrase of 16 to 256 characters",
    );
  directory = resolve(directory);
  const rel = relative(process.cwd(), directory);
  if (!rel || (!rel.startsWith("..") && !isAbsolute(rel)))
    throw new Error(
      "Recovery keys must be stored outside the product source directory",
    );
  await secureDirectory(directory);
  const privatePath = join(directory, "backup-recovery.private.pem"),
    publicPath = join(directory, "backup-encryption.public.pem");
  for (const file of [privatePath, publicPath]) {
    try {
      await lstat(file);
    } catch (error) {
      if (error.code === "ENOENT") continue;
      throw error;
    }
    throw new Error(
      "Recovery key files already exist; they will not be overwritten",
    );
  }
  const keys = await generate("rsa", {
    modulusLength: 3072,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: {
      type: "pkcs8",
      format: "pem",
      cipher: "aes-256-cbc",
      passphrase,
    },
  });
  await writeFile(privatePath, keys.privateKey, { flag: "wx", mode: 0o600 });
  await writeFile(publicPath, keys.publicKey, { flag: "wx", mode: 0o600 });
  return { privatePath, publicPath, keyId: backupPublicKey(keys.publicKey).id };
}
if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    if (process.argv.length !== 3)
      throw new Error(
        "Usage: node scripts/backup-keys.mjs ABSOLUTE_PRIVATE_DIRECTORY",
      );
    const passphrase = await hiddenQuestion(
        "Recovery passphrase (16+ characters, hidden): ",
      ),
      confirmed = await hiddenQuestion("Repeat recovery passphrase: ");
    if (passphrase !== confirmed)
      throw new Error("The recovery passphrases do not match");
    console.log(
      JSON.stringify(
        await generateBackupKeys({ directory: process.argv[2], passphrase }),
      ),
    );
    console.log(
      "Keep the encrypted PRIVATE key and its passphrase offline, in separate safe places. Copy only the PUBLIC key to the coordinator. No backup or upload has run.",
    );
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
