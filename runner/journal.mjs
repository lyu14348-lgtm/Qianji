import { readdir, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { loadDeviceConfig, saveDeviceConfig } from "./vault.mjs";
const idPattern = /^[a-f0-9-]{36}$/;

/** The original endpoint records intent before acknowledging or launching a run. */
export class RunJournal {
  constructor(
    directory,
    { load = loadDeviceConfig, save = saveDeviceConfig } = {},
  ) {
    this.directory = directory;
    this.load = load;
    this.save = save;
  }
  path(id) {
    if (!idPattern.test(id)) throw new Error("Invalid journal ID");
    return join(this.directory, id + ".json");
  }
  async put(record) {
    if (JSON.stringify(record).length > 128000)
      throw new Error("Journal size exceeded");
    await this.save(this.path(record.id), record);
  }
  async entries() {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const result = [];
    for (const name of await readdir(this.directory)) {
      if (!name.endsWith(".json") || !idPattern.test(name.slice(0, -5)))
        continue;
      const record = await this.load(join(this.directory, name));
      if (record.id !== name.slice(0, -5))
        throw new Error("Journal identity mismatch");
      result.push(record);
    }
    return result;
  }
}
