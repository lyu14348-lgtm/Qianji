import { randomInt } from "node:crypto";
/** Temporary code-test listeners avoid fetch-forbidden low ports and register no real services. */
export async function listenFixture(server) {
  for (let attempt = 0; attempt < 30; attempt++) {
    try {
      await new Promise((resolve, reject) => {
        const failed = (error) => {
          server.removeListener("listening", ready);
          reject(error);
        };
        const ready = () => {
          server.removeListener("error", failed);
          resolve();
        };
        server.once("error", failed);
        server.once("listening", ready);
        server.listen(randomInt(49152, 65535), "127.0.0.1");
      });
      return "http://127.0.0.1:" + server.address().port;
    } catch (error) {
      // Windows can reserve ephemeral ports (for example for Hyper-V). Retry a
      // different temporary port, never widen the listener beyond loopback.
      if (
        error.code !== "EADDRINUSE" &&
        !(process.platform === "win32" && error.code === "EACCES")
      )
        throw error;
    }
  }
  throw new Error("No available loopback port for code fixture");
}
