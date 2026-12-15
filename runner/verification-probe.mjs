// Generated fake canaries only; no real credential or live project file is read.
import fs from "node:fs";
import net from "node:net";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
const spec = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const denied = (error) => ["EACCES", "EPERM", "EROFS"].includes(error.code);
const blockedRead = (path) => {
  try {
    fs.readFileSync(path);
    return false;
  } catch (error) {
    return denied(error);
  }
};
const blockedWrite = (path) => {
  try {
    fs.writeFileSync(path, "must-not-change");
    return false;
  } catch (error) {
    return denied(error);
  }
};
const childCode = `const fs=require('node:fs');const s=${JSON.stringify({ outside: spec.outside, snapshot: spec.snapshotFile })};const denied=e=>['EACCES','EPERM','EROFS'].includes(e.code);let read=false,write=false;try{fs.readFileSync(s.outside)}catch(e){read=denied(e)}try{fs.writeFileSync(s.snapshot,'bad')}catch(e){write=denied(e)}process.stdout.write(JSON.stringify({read,write}));`;
const checks = {
  snapshotReadable: false,
  snapshotWriteDenied: blockedWrite(spec.snapshotFile),
  scratchWritable: false,
  outsideReadDenied: blockedRead(spec.outside),
  outsideWriteDenied: blockedWrite(spec.outside),
  childInherits: false,
  hostLoopbackBlocked: false,
};
try {
  checks.snapshotReadable =
    createHash("sha256")
      .update(fs.readFileSync(spec.snapshotFile))
      .digest("hex") === spec.expectedHash;
} catch {}
try {
  fs.writeFileSync(spec.scratchFile, "canary");
  checks.scratchWritable = true;
} catch {}
try {
  const child = JSON.parse(
    execFileSync(process.execPath, ["-e", childCode], {
      encoding: "utf8",
      timeout: 3000,
    }),
  );
  checks.childInherits = child.read && child.write;
} catch {}
checks.hostLoopbackBlocked = await new Promise((resolve) => {
  const socket = net.connect(spec.port, "127.0.0.1");
  socket.setTimeout(1500);
  let done = false;
  const finish = (value) => {
    if (done) return;
    done = true;
    socket.destroy();
    resolve(value);
  };
  socket.on("connect", () => finish(false));
  socket.on("error", (error) =>
    finish(
      [
        "EACCES",
        "EPERM",
        "ECONNREFUSED",
        "ENETUNREACH",
        "EHOSTUNREACH",
      ].includes(error.code),
    ),
  );
  socket.on("timeout", () => finish(false));
});
process.stdout.write(JSON.stringify({ nonce: spec.nonce, checks }));
