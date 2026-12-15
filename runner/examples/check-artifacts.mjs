// EXAMPLE ONLY: the device owner must adapt these assertions to the actual task.
// Copy this trusted checker OUTSIDE the writable project before registration.
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import assert from "node:assert/strict";

assert.equal(
  process.argv.length,
  3,
  "Expected the immutable snapshot directory",
);
const artifact = JSON.parse(
  await readFile(resolve(process.argv[2], "artifact.json"), "utf8"),
);
assert.equal(artifact.schemaVersion, 1);
assert.equal(typeof artifact.title, "string");
assert.ok(artifact.title.trim().length > 0 && artifact.title.length <= 200);
assert.ok(
  Array.isArray(artifact.items) &&
    artifact.items.length > 0 &&
    artifact.items.length <= 100,
);
const ids = new Set();
for (const item of artifact.items) {
  assert.equal(typeof item.id, "string");
  assert.ok(item.id.length > 0 && !ids.has(item.id), "Item IDs must be unique");
  ids.add(item.id);
  assert.equal(typeof item.label, "string");
  assert.ok(item.label.trim().length > 0);
}
console.log(
  "The example structure assertions passed; this does not certify project acceptance.",
);
