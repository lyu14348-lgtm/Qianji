import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { restoreBackupArchive } from "../server/backup-archive.mjs";
import { hiddenQuestion } from "./backup-keys.mjs";
if (process.argv.length !== 10)
  throw new Error(
    "Usage: node scripts/backup-restore.mjs --archive ABSOLUTE_PATH --receipt TRUSTED_RECEIPT_JSON --private-key ABSOLUTE_PATH --destination NEW_ABSOLUTE_DIRECTORY",
  );
const args = Object.fromEntries(
  Array.from({ length: 4 }, (_, index) => [
    process.argv[2 + index * 2],
    process.argv[3 + index * 2],
  ]),
);
if (
  !["--archive", "--receipt", "--private-key", "--destination"].every(
    (key) => typeof args[key] === "string",
  )
)
  throw new Error("Missing restore arguments");
const receipt = JSON.parse(await readFile(resolve(args["--receipt"]), "utf8"));
const confirmation = await hiddenQuestion(
  "Stop the old controller and its Runner processes. Type SOURCE_CONTROL_STOPPED to confirm: ",
);
if (confirmation !== "SOURCE_CONTROL_STOPPED")
  throw new Error(
    "Restore cancelled; the old controller must be stopped first",
  );
const passphrase = await hiddenQuestion("Recovery key passphrase (hidden): ");
try {
  console.log(
    JSON.stringify(
      await restoreBackupArchive({
        archive: resolve(args["--archive"]),
        destination: resolve(args["--destination"]),
        expectedSha256: receipt.sha256,
        privateKey: await readFile(resolve(args["--private-key"]), "utf8"),
        passphrase,
        sourceStopped: true,
      }),
    ),
  );
  console.log(
    "Restored into quarantine. No service or Runner has been started. Reconnect devices and review authority before resuming work.",
  );
} catch (error) {
  console.error(
    /^BACKUP_[A-Z_]+$/.test(error.code || error.message)
      ? error.code || error.message
      : "BACKUP_RESTORE_FAILED: check the trusted receipt, recovery key and passphrase",
  );
  process.exitCode = 1;
}
