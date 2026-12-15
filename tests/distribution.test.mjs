import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const load = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");

test("community packages use the same license and contact details", () => {
  const pkg = JSON.parse(load("package.json"));
  assert.equal(pkg.license, JSON.parse(load("package-lock.json")).packages[""].license);
  assert.equal(pkg.license, "SEE LICENSE IN LICENSE");
  assert.match(load("LICENSE"), /^# PolyForm Noncommercial License 1\.0\.0/);
  assert.match(load("harmony/oh-package.json5"), /PolyForm-Noncommercial-1\.0\.0/);
  for (const file of ["README.md", "NOTICE", "SECURITY.md"]) {
    assert.ok(load(file).includes(pkg.bugs.email));
  }
});

test("community builds have independent storage and visible server setup", () => {
  assert.match(load("desktop/main.cjs"), /"Qianji Community"/);
  assert.match(load("desktop/installer.iss"), /Programs\\QianjiCommunity/);
  const phone = load("harmony/entry/src/main/ets/pages/Index.ets");
  assert.match(phone, /this\.origin = this\.settings\.origin \|\| ''/);
  assert.match(phone, /if\(this\.settings\?\.origin\).*this\.loginForm\(\).*this\.connectionForm\(\)/);
  const bundle = JSON.parse(load("harmony/AppScope/app.json5")).app.bundleName;
  assert.ok(load("harmony/entry/src/main/ets/lib/PhoneNotifications.ets").includes("'" + bundle + "'"));
});
