import { readFile, realpath, stat } from "node:fs/promises";
import { dirname, resolve, isAbsolute, relative, extname } from "node:path";
/** Read only the explicit installation manifest and its local image, never URLs or scripts. */
export async function readCliIcon(executable) {
  try {
    if (!isAbsolute(executable)) return null;
    const root = dirname(await realpath(executable));
    const manifest = resolve(root, "package.json");
    const manifestReal = await realpath(manifest);
    if (relative(root, manifestReal).startsWith("..")) return null;
    if ((await stat(manifest)).size > 65536) return null;
    const metadata = JSON.parse(await readFile(manifest, "utf8"));
    const icon =
      typeof metadata.icon === "string"
        ? metadata.icon
        : metadata.threeBody?.icon;
    if (
      typeof icon !== "string" ||
      isAbsolute(icon) ||
      icon.includes(":") ||
      ![".png", ".jpg", ".jpeg", ".webp"].includes(extname(icon).toLowerCase())
    )
      return null;
    const path = await realpath(resolve(root, icon));
    const sub = relative(root, path);
    if (
      !sub ||
      sub.startsWith("..") ||
      isAbsolute(sub) ||
      (await stat(path)).size > 1048576
    )
      return null;
    const bytes = await readFile(path);
    const png = bytes
      .subarray(0, 8)
      .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    const jpeg = bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
    const webp =
      bytes.toString("ascii", 0, 4) === "RIFF" &&
      bytes.toString("ascii", 8, 12) === "WEBP";
    if (!png && !jpeg && !webp) return null;
    return { base64: bytes.toString("base64"), source: "local_manifest" };
  } catch {
    return null;
  }
}
