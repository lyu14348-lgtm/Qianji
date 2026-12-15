import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript-ast";

const root = "harmony/entry/src/main/";
const photo = await readFile(root + "resources/base/media/antigravity.png");
const bytes = Uint8Array.from(photo).buffer;
const attachment = {
  id: "historical_image",
  name: "项目图片.JPEG ",
  size: photo.length,
  sha256: createHash("sha256").update(photo).digest("hex").toUpperCase(),
};

// Compile only ArkTS logic. ArkUI builders are separately checked by the native compiler.
async function load(name, deps = {}, hasDigest = true) {
  let source = await readFile(root + "ets/" + name + ".ets", "utf8");
  if (name === "components/ChatImage") {
    source = source
      .slice(0, source.indexOf("  @Builder"))
      .replace("@Component", "")
      .replace("export struct", "export class")
      .replaceAll("@State ", "");
    source +=
      "}\nexport function settled() { return Promise.all([thumbnails, originals]); }";
  }
  const compiled = ts.transpileModule(source, {
    fileName: name + ".ts",
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  });
  const exports = {};
  vm.runInNewContext(
    compiled.outputText,
    {
      exports,
      Error,
      Uint8Array,
      ArrayBuffer,
      canIUse: (name) =>
        hasDigest &&
        name === "SystemCapability.Security.CryptoFramework.MessageDigest",
      require(id) {
        assert.ok(
          Object.hasOwn(deps, id),
          "Unexpected native dependency " + id,
        );
        return deps[id];
      },
    },
    { filename: name + ".ets", timeout: 1000 },
  );
  return exports;
}

const policy = await load("lib/ChatImagePolicy");
async function fixture({ hasDigest = true, fs = {} } = {}) {
  const writes = [];
  let requests = 0;
  const files = await load(
    "lib/Files",
    {
      "@kit.CoreFileKit": {
        picker: {
          DocumentViewPicker: class {
            async save() {
              return ["memory"];
            }
          },
        },
        fileIo: {
          OpenMode: { WRITE_ONLY: 1, TRUNC: 2 },
          openSync: () => ({ fd: 0 }),
          writeSync(_, data) {
            writes.push(Buffer.from(data));
            return data.byteLength;
          },
          fsyncSync() {},
          closeSync() {},
          ...fs,
        },
      },
      "@kit.ArkTS": {},
      "@kit.CryptoArchitectureKit": {
        cryptoFramework: {
          createMd(algorithm) {
            const hash = createHash(algorithm);
            return {
              async update({ data }) {
                hash.update(data);
              },
              async digest() {
                return { data: hash.digest() };
              },
            };
          },
        },
      },
    },
    hasDigest,
  );
  const { ChatImage, settled } = await load("components/ChatImage", {
    "../lib/Files": files,
    "../lib/ChatImagePolicy": policy,
    "../lib/Api": { NativeApi: class {} },
    "../lib/LocalStore": { LocalStore: class {} },
    "@kit.ImageKit": {
      image: {
        createImageSource() {
          return {
            async getImageInfo() {
              return { size: { width: 4000, height: 3000 } };
            },
            async createPixelMap(opts) {
              return { ...opts, async release() {} };
            },
            async release() {},
          };
        },
      },
    },
  });
  const api = {
    origin: "https://fixtures.invalid",
    userId: "owner",
    async binary(path) {
      assert.equal(path, "/files/" + attachment.id);
      requests++;
      return bytes;
    },
  };
  const card = Object.assign(new ChatImage(), {
    file: attachment,
    api,
    current: () => true,
  });
  return { card, api, files, settled, writes, requests: () => requests };
}

test("Harmony never opens the output file without checksum support", async () => {
  let opened = false;
  const { files, api, writes } = await fixture({
    hasDigest: false,
    fs: {
      openSync() {
        opened = true;
      },
    },
  });
  await assert.rejects(
    files.saveAttachment({}, api, attachment),
    files.AttachmentIntegrityError,
  );
  assert.equal(opened, false);
  assert.equal(writes.length, 0);
});

test("Harmony closes the file on a failed write and never reports success", async () => {
  let closed = 0,
    saved = 0;
  const { files, api } = await fixture({
    fs: { writeSync: () => 0, closeSync: () => closed++ },
  });
  await assert.rejects(
    files.saveAttachment(
      {},
      api,
      attachment,
      () => true,
      () => saved++,
    ),
    /无法保存文件/,
  );
  assert.equal(closed, 1);
  assert.equal(saved, 0);
});

test("Harmony chat detects historical raster names and leaves documents as files", () => {
  for (const name of [
    "头像.JPEG ",
    "logo.JPE",
    "a.png",
    "a.apng",
    "b.WeBP",
    "C.GIF",
    "f.jfif",
    "a.bmp",
  ]) {
    assert.ok(policy.isChatImage({ ...attachment, name }));
  }
  for (const name of ["a.svg", "b.png.html", "a.pdf", "f.exe"]) {
    assert.ok(!policy.isChatImage({ ...attachment, name }));
  }
  for (const size of [0, -1, 0.2, 10485761])
    assert.ok(!policy.isChatImage({ ...attachment, size }));
  assert.ok(policy.isRasterPayload(bytes));
  assert.ok(!policy.isRasterPayload(new TextEncoder().encode("<svg/>").buffer));
});

test("Harmony image sizes and dragging are bounded by the fitted raster", () => {
  assert.equal(policy.previewSize(100000, 2, true), undefined);
  assert.equal(policy.previewSize(8000, 8000, false), undefined);
  const landscape = { width: 1200, height: 600 };
  const viewport = { width: 320, height: 640 };
  const zoom = policy.fitImageView(landscape, viewport, 6, 800, -800);
  assert.equal(zoom.scale, 4);
  assert.equal(zoom.x, 480);
  assert.equal(Math.abs(zoom.y), 0);
  const fit = policy.fitImageView(landscape, viewport, 1, 100, 200);
  assert.equal(fit.x + fit.y, 0);
  for (const full of [false, true]) {
    const size = policy.previewSize(4000, 6000, full);
    assert.ok(size.height <= (full ? 2560 : 512));
    assert.ok(size.width * size.height <= (full ? 4000000 : 196608));
  }
});

test("Harmony history loads only when visible and never opens a save dialog to view", async () => {
  const { card, settled, writes, requests } = await fixture();
  card.aboutToAppear();
  await settled();
  assert.equal(requests(), 0);
  card.setInViewport(true);
  await settled();
  assert.ok(card.pixels.desiredSize.width <= 512);
  assert.equal(writes.length, 0);
  card.setInViewport(false);
  assert.equal(card.pixels, undefined);
  card.setInViewport(true);
  await settled();
  assert.ok(card.pixels);
  card.aboutToDisappear();
});

test("Harmony image retry, zoom and rendering failure leave original download explicit", async () => {
  const { card, api, settled, writes } = await fixture();
  const binary = api.binary;
  api.binary = async () => {
    throw Object.assign(new Error(), { status: 404 });
  };
  card.full = true;
  card.aboutToAppear();
  await settled();
  assert.ok(card.failed);
  assert.match(card.failureText, /已移除/);
  api.binary = binary;
  card.load();
  await settled();
  card.viewport = { width: 320, height: 520 };
  card.toggleZoom();
  assert.ok(card.view.scale > 1);
  card.toggleZoom();
  assert.equal(card.view.scale, 1);
  card.renderFailed();
  assert.ok(card.failed);
  assert.equal(card.pixels, undefined);
  assert.equal(writes.length, 0);
  card.aboutToDisappear();
});

test("Harmony ignores delayed image results after account, server or conversation changes", async () => {
  for (const key of ["origin", "userId", "channel"]) {
    const { card, api, settled } = await fixture();
    api.binary = async () => {
      if (key === "channel") card.current = () => false;
      else api[key] = "other";
      return bytes;
    };
    card.aboutToAppear();
    card.setInViewport(true);
    await settled();
    assert.equal(card.pixels, undefined);
    card.aboutToDisappear();
  }
});

test("Harmony saves the exact verified bytes only for an active request", async () => {
  const { api, files, writes, requests } = await fixture();
  let confirmed = 0;
  const onSaved = () => confirmed++;
  await files.saveAttachment({}, api, attachment, () => false, onSaved);
  assert.equal(requests(), 0);
  await assert.rejects(
    files.readVerifiedAttachment(api, { ...attachment, id: "../other" }),
  );
  await assert.rejects(
    files.saveAttachment(
      {},
      api,
      { ...attachment, sha256: "0".repeat(64) },
      () => true,
      onSaved,
    ),
    /checksum/,
  );
  await assert.rejects(
    files.saveAttachment(
      {},
      api,
      { ...attachment, size: 2 },
      () => true,
      onSaved,
    ),
    /Incomplete/,
  );
  assert.equal(writes.length, 0);
  assert.equal(confirmed, 0);
  await files.saveAttachment({}, api, attachment, () => true, onSaved);
  assert.equal(confirmed, 1);
  assert.deepEqual(writes, [photo]);
});
