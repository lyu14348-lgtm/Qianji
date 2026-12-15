import { harmonyFingerprint } from "./harmony-source.mjs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
process.chdir(resolve(dirname(fileURLToPath(import.meta.url)), ".."));
console.log(await harmonyFingerprint());
