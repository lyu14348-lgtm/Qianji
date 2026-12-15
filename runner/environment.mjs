/** Do not pass the host assistant's tool bridge, internal identity, or paid API keys to a provider. */
const allowed = new Set([
  "PATH",
  "PATHEXT",
  "SYSTEMROOT",
  "WINDIR",
  "COMSPEC",
  "PROGRAMFILES",
  "PROGRAMFILES(X86)",
  "PROGRAMW6432",
  "USERPROFILE",
  "HOMEDRIVE",
  "HOMEPATH",
  "HOME",
  "APPDATA",
  "LOCALAPPDATA",
  "TEMP",
  "TMP",
  "TMPDIR",
  "USERNAME",
  "USERDOMAIN",
  "LANG",
  "LC_ALL",
  "TERM",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "NO_PROXY",
  "NODE_EXTRA_CA_CERTS",
  "SSL_CERT_FILE",
  "CODEX_HOME",
  "CODEX_PERMISSION_PROFILE",
  "CODEX_SANDBOX_NETWORK_DISABLED",
  "CODEX_WINDOWS_SANDBOX_PACKAGE_FAMILY",
]);
export function providerEnvironment(source = process.env) {
  const result = {};
  for (const [key, value] of Object.entries(source))
    if (allowed.has(key.toUpperCase()) && typeof value === "string")
      result[key] = value;
  return result;
}
