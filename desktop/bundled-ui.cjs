const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { createHash } = require("node:crypto");
const { DEFAULT_SERVER } = require("./connection-policy.cjs");

// Only the first document of the official desktop app is local. The page
// keeps its existing origin, cookies and native IPC checks. Release the
// handler before the page can make any API, upload or event-stream requests.
function packagedDocument(dist) {
  const index = readFileSync(join(dist, "index.html"), "utf8");
  function asset(pattern) {
    const match = index.match(pattern);
    if (!match) throw Error("Missing desktop entry asset");
    const body = readFileSync(join(dist, match[1]), "utf8").replace(
      /\r\n?/g,
      "\n",
    );
    if (/<\/(script|style)/i.test(body))
      throw Error("Invalid desktop entry asset");
    return { tag: match[0], body };
  }
  const script = asset(
    /<script type="module" crossorigin src="\/(assets\/index-[\w-]+\.js)"><\/script>/,
  );
  const style = asset(
    /<link rel="stylesheet" crossorigin href="\/(assets\/index-[\w-]+\.css)">/,
  );
  const hash = createHash("sha256").update(script.body).digest("base64");
  const html = index
    .replace(
      script.tag,
      () => '<script type="module">' + script.body + "</script>",
    )
    .replace(style.tag, () => "<style>" + style.body + "</style>");
  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Content-Security-Policy":
        "default-src 'self'; script-src 'sha256-" +
        hash +
        "'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'",
    },
  });
}

async function loadInterface(window, origin, dist, version) {
  if (origin !== DEFAULT_SERVER) return window.loadURL(origin);
  const { newerInterface } = await import("./ui-release.mjs");
  if (await newerInterface(origin, version)) return window.loadURL(origin);
  const page = packagedDocument(dist);
  const protocol = window.webContents.session.protocol;
  let active = true;
  const release = () => {
    if (active) protocol.unhandle("https");
    active = false;
  };
  protocol.handle("https", (request) => {
    if (request.method !== "GET" || request.url !== origin + "/")
      return Response.error();
    release();
    return page;
  });
  try {
    await window.loadURL(origin);
  } finally {
    release();
  }
}
module.exports = { loadInterface, packagedDocument };
