import { readFile, realpath } from "node:fs/promises";
import { dirname, resolve, relative, isAbsolute, extname } from "node:path";
/** Resolve npm's fixed JS target; never invoke a batch shell or evaluate wrapper text. */
export async function resolveProviderLauncher(path) {
  if (!/\.(cmd|bat)$/i.test(path)) return path;
  try {
    const text = await readFile(path, "utf8");
    if (text.length > 32768) return null;
    const match = text.match(
      /"%dp0%[\\/](node_modules[\\/][^"\r\n]+\.[cm]?js)"/i,
    );
    if (!match) return null;
    const base = resolve(dirname(path), "node_modules"),
      target = await realpath(resolve(dirname(path), match[1]));
    const sub = relative(base, target);
    if (sub.startsWith("..") || isAbsolute(sub)) return null;
    return target;
  } catch {
    return null;
  }
}
export function providerLaunch(command, args) {
  if (/\.(cmd|bat|ps1)$/i.test(command)) throw Error("UNSAFE_CLI_LAUNCHER");
  return /\.[cm]?js$/i.test(command)
    ? { command: process.execPath, args: [command, ...args] }
    : { command, args };
}
