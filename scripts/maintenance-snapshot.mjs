import { DatabaseSync, backup } from "node:sqlite";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { createHash } from "node:crypto";
const data = resolve(process.env.TB_DATA_DIR || "data");
const dir = join(data, "maintenance");
await mkdir(dir, { recursive: true, mode: 0o700 });
const name = "pre-upgrade-" + Date.now() + ".sqlite";
const file = join(dir, name);
const db = new DatabaseSync(join(data, "three-body.sqlite"), {
  readOnly: true,
});
try {
  await backup(db, file);
} finally {
  db.close();
}
const snapshot = new DatabaseSync(file, { readOnly: true });
let verified = false;
try {
  verified =
    snapshot.prepare("PRAGMA integrity_check").get().integrity_check === "ok";
} finally {
  snapshot.close();
}
if (!verified) throw new Error("Snapshot integrity verification failed");
const sha256 = createHash("sha256")
  .update(await readFile(file))
  .digest("hex");
await writeFile(
  file + ".json",
  JSON.stringify({
    createdAt: new Date().toISOString(),
    scope: "local_maintenance_snapshot_only",
    file: name,
    sha256,
    integrity: "ok",
    offsiteBackup: false,
    encrypted: false,
  }),
);
console.log(
  JSON.stringify({
    snapshot: name,
    integrity: "ok",
    scope: "local_maintenance_only",
  }),
);
