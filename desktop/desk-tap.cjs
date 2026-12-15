const { spawn } = require("node:child_process");
const { join } = require("node:path");

// A guard pipe can never perform input. Only the separate tap helper accepts
// a bounded hit test and invocation of that exact foreground target.
function privatePipe(signal, args) {
  if (process.platform !== "win32" || signal.aborted)
    throw Error("TAP_UNAVAILABLE");
  const child = spawn(
    join(__dirname, "ThreeBodyDeskTap.exe"),
    [String(process.pid), ...args],
    {
      shell: false,
      windowsHide: true,
      stdio: ["pipe", "pipe", "ignore"],
      cwd: __dirname,
    },
  );
  let wait,
    closed = false,
    buffer = "";
  function close() {
    if (closed) return;
    closed = true;
    signal.removeEventListener("abort", close);
    if (wait) {
      clearTimeout(wait.timer);
      wait.reject(Error("TAP_STOPPED"));
      wait = null;
    }
    child.stdin.destroy();
    child.kill();
  }
  child.once("error", close);
  // The disabled reason may still be buffered on stdout after process exit.
  child.once("close", close);
  child.stdin.on("error", close);
  child.stdout.on("error", close);
  child.stdout.setEncoding("ascii");
  child.stdout.on("data", (data) => {
    buffer += data;
    if (buffer.length > 96 || !wait) return close();
    if (!buffer.endsWith("\n")) return;
    const value = buffer.trim();
    buffer = "";
    clearTimeout(wait.timer);
    wait.resolve(value);
    wait = null;
  });
  signal.addEventListener("abort", close, { once: true });
  const send = (cmd) =>
    new Promise((resolve, reject) => {
      if (closed || wait || signal.aborted)
        return reject(Error("TAP_UNAVAILABLE"));
      wait = { resolve, reject, timer: setTimeout(close, cmd ? 1700 : 4000) };
      if (cmd) child.stdin.write(cmd + "\n", "ascii");
    });
  return { send, close };
}

async function createDeskGuard({ bar, signal }) {
  const bytes = bar.getNativeWindowHandle();
  const hwnd =
    bytes.length === 8 ? bytes.readBigUInt64LE() : bytes.readUInt32LE();
  const { send, close } = privatePipe(signal, ["guard", String(hwnd)]);
  try {
    if ((await send()) !== "guard") throw Error("GUARD_UNAVAILABLE");
    return {
      safe: async () => (await send("check")) === "safe",
      close,
    };
  } catch (e) {
    close();
    throw e;
  }
}

async function createDeskTap({ display, signal, ownerDesktop = false }) {
  const { send, close } = privatePipe(signal, ownerDesktop === true ? ["owner"] : []);
  try {
    const greeting = await send();
    if (greeting === "disabled session") throw Error("TAP_SESSION");
    if (greeting === "disabled elevated") throw Error("TAP_ELEVATED");
    const match = /^ready (\d{1,5}) (\d{1,5})$/.exec(greeting);
    if (!match) throw Error("TAP_UNAVAILABLE");
    const w = Number(match[1]),
      h = Number(match[2]);
    const measured = display.bounds;
    if (
      !w ||
      !h ||
      measured.x !== 0 ||
      measured.y !== 0 ||
      !Number.isFinite(display.scaleFactor) ||
      Math.abs(measured.width * display.scaleFactor - w) > 3 ||
      Math.abs(measured.height * display.scaleFactor - h) > 3
    )
      throw Error("UNMAPPED_DISPLAY");
    return {
      probe: async () => {
        const stamp = await send("probe");
        return /^\d{1,20}:\d{1,10}$/.test(stamp) ? stamp : null;
      },
      textInput: true,
      ownerPointer: true,
      directTouch: true,
      liveEdit: true,
      editable: async () => (await send("field"))==="editable",
      pointer: async (stamp,x,y,p) => {
        if(!/^\d{1,20}:\d{1,10}$/.test(stamp)||!p||typeof p!=="object")return false;
        const valid=n=>Number.isFinite(n)&&n>=.01&&n<=.99;
        if(!valid(x)||!valid(y))return false;
        const pixel=(u,v)=>[Math.floor(w*u),Math.floor(h*v)];
        const fields=[p.kind,stamp,...pixel(x,y)];
        if(p.kind==="drag" && Object.keys(p).length===3 && valid(p.x)&&valid(p.y))
          fields.push(...pixel(p.x,p.y));
        else if(p.kind==="wheel" && Object.keys(p).length===2 && Number.isInteger(p.steps)&&p.steps!==0&&Math.abs(p.steps)<=6)fields.push(p.steps);
        else if(!["click","move","right","double"].includes(p.kind)||Object.keys(p).length!==1)return false;
        return await send(fields.join(" "))==="ready";
      },
      prepare: async (stamp, x, y, text, focused=false) => {
        if (
          !/^\d{1,20}:\d{1,10}$/.test(stamp) ||
          ![x, y].every((v) => Number.isFinite(v) && v >= 0.01 && v <= 0.99)
        )
          return false;
        return (
          (await send(
            (text === undefined ? "prepare " : focused ? "focused " : "fill ") +
              stamp +
              " " +
              Math.floor(w * x) +
              " " +
              Math.floor(h * y) + (text === undefined ? "" : " " + (text===""&&focused?"-":Buffer.from(text,"utf8").toString("base64"))),
          )) === "ready"
        );
      },
      invoke: async () => {
        const result = await send("invoke");
        if (result !== "blocked" && result !== "done")
          throw Error("TAP_UNCERTAIN");
        return result === "done";
      },
      close,
    };
  } catch (e) {
    close();
    throw e;
  }
}
module.exports = { createDeskTap, createDeskGuard };
