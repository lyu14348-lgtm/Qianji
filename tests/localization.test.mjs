import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
test("all extracted UI strings have English translations with matching interpolation placeholders", async () => {
  const keys = JSON.parse(
    await readFile("src/locales/source-keys.json", "utf8"),
  );
  const dictionary = {
    ...JSON.parse(await readFile("src/locales/en.json", "utf8")),
    ...JSON.parse(await readFile("src/locales/extra-en.json", "utf8")),
  };
  const placeholders = (s) =>
    [...s.matchAll(/\{\d+\}/g)].map((m) => m[0]).sort();
  assert.ok(keys.length > 300);
  for (const key of keys) {
    assert.ok(dictionary[key], "Missing English UI text: " + key);
    assert.deepEqual(placeholders(dictionary[key]), placeholders(key), key);
    if (key !== "简体中文")
      assert.equal(/[\u3400-\u9fff]/.test(dictionary[key]), false, key);
  }
});
