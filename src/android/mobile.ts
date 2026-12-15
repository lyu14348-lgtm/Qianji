import { themePalette } from "../../harmony/entry/src/main/ets/lib/ThemePalette.ets";
import "./mobile.css";

const root = document.documentElement;
function syncPalette() {
  const colors = themePalette(
    root.dataset.theme || "classic",
    root.dataset.mode === "dark",
  );
  [
    "bg",
    "rail",
    "panel",
    "surface",
    "selected",
    "text",
    "muted",
    "phone-link",
  ].forEach((token, i) => root.style.setProperty("--" + token, colors[i]));
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute("content", colors[0]);
}
new MutationObserver(syncPalette).observe(root, {
  attributeFilter: ["data-theme", "data-mode"],
});
syncPalette();
