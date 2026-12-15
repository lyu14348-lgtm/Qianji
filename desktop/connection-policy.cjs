// Community builds use the embedded coordinator until the user selects a server.
const DEFAULT_SERVER = null;
function startupConnection(saved) {
  return {url: saved || null, migrated: false};
}
module.exports = { startupConnection, DEFAULT_SERVER };
