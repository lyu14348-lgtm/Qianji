import base from "../vite.config.ts";
import { defineConfig } from "vite";
import { readFileSync, mkdirSync, copyFileSync } from "node:fs";

const media = "harmony/entry/src/main/resources/base/media/";
const icon = "android/app/src/main/res/drawable-nodpi/";
export default defineConfig({
  ...base,
  build: {
    ...base.build,
    target: "chrome105",
    outDir: "android/ui-dist",
    emptyOutDir: true,
  },
  plugins: [
    base.plugins,
    {
      name: "harmony-resources",
      load(id) {
        if (id.endsWith("/ThemePalette.ets")) {
          return readFileSync(id, "utf8").replace(
            "key:string, dark:boolean):string[]",
            "key, dark)",
          );
        }
      },
      buildStart() {
        mkdirSync(icon, { recursive: true });
        copyFileSync(media + "brand_logo.png", icon + "brand_logo.png");
        for (const name of [
          "attach.svg",
          "emoji.svg",
          "send.svg",
          "group.svg",
          "nav_messages.svg",
          "nav_notifications.svg",
          "nav_me.svg",
          "codex.png",
          "antigravity.png",
          "qoder.png",
          "brand_logo.png",
        ])
          this.emitFile({
            type: "asset",
            fileName: "harmony/" + name,
            source: readFileSync(media + name),
          });
      },
    },
  ],
});
