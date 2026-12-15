function coordinatorOrigin(value) {
  const u = new URL(value);
  if (u.username || u.password || u.pathname !== "/" || u.search || u.hash)
    throw new Error("Invalid coordinator address");
  if (
    u.protocol !== "https:" &&
    !(
      u.protocol === "http:" &&
      ["127.0.0.1", "localhost", "[::1]"].includes(u.hostname)
    )
  )
    throw new Error("Remote coordinator requires HTTPS");
  return u.origin;
}
function officialLogin(value) {
  try {
    const u = new URL(value);
    return (
      u.protocol === "https:" &&
      !u.username &&
      !u.password &&
      ["auth.openai.com", "chatgpt.com"].includes(u.hostname)
    );
  } catch {
    return false;
  }
}
module.exports = { coordinatorOrigin, officialLogin };
