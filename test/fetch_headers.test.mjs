import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const projectRoot = path.resolve(import.meta.dirname, "..");
const commonRoot = path.join(projectRoot, "addons/godot_mini_game/templates/common");

function moduleUrl(source) {
  return `data:text/javascript;charset=utf-8,${encodeURIComponent(source)}#${Date.now()}-${Math.random()}`;
}

async function loadFetchFixture() {
  delete globalThis.wx;
  delete globalThis.tt;
  delete globalThis.TTMinis;
  delete globalThis.__godotMiniGamePlatformRuntime;
  delete globalThis.PlatformRuntime;

  const calls = [];
  globalThis.GameGlobal = { __platform: "wechat" };
  globalThis.wx = {
    getFileSystemManager() { return {}; },
    request(options) {
      calls.push(options);
      options.success({
        data: new Uint8Array([1, 2, 3]).buffer,
        statusCode: 200,
        errMsg: "request:ok",
        header: [["Content-Type", "application/octet-stream"]],
      });
    },
  };

  const runtimeSource = fs.readFileSync(path.join(commonRoot, "js/platform_runtime.js"), "utf8");
  const runtimeUrl = moduleUrl(runtimeSource);
  const fetchSource = fs.readFileSync(path.join(commonRoot, "fetch.js"), "utf8")
    .replace('"./js/platform_runtime"', JSON.stringify(runtimeUrl));
  await import(moduleUrl(fetchSource));
  return { calls, ...globalThis.GameGlobal };
}

async function testTupleHeadersPreserveCredentialsAndBinaryNegotiation() {
  const fixture = await loadFetchFixture();
  const headers = new fixture.Headers([
    ["Authorization", "Bearer token"],
    ["Accept", "application/octet-stream"],
  ]);

  assert.deepEqual([...headers], [
    ["Authorization", "Bearer token"],
    ["Accept", "application/octet-stream"],
  ]);
  assert.equal(headers.get("authorization"), "Bearer token");
  assert.equal(headers.get("ACCEPT"), "application/octet-stream");

  const response = await fixture.fetch("https://api.example.com/data.bin", { headers });
  assert.equal(fixture.calls.length, 1);
  assert.deepEqual(fixture.calls[0].header, {
    Authorization: "Bearer token",
    Accept: "application/octet-stream",
  });
  assert.equal(fixture.calls[0].responseType, "arraybuffer");
  assert.deepEqual([...new Uint8Array(await response.arrayBuffer())], [1, 2, 3]);
}

async function testNativeHeadersAndExplicitArrayBufferAreAccepted() {
  const nativeHeaders = typeof globalThis.Headers === "function"
    ? new globalThis.Headers({ Authorization: "Basic abc", Accept: "text/plain" })
    : {
        forEach(callback) {
          callback("Basic abc", "authorization");
          callback("text/plain", "accept");
        },
      };
  const fixture = await loadFetchFixture();

  await fixture.fetch("https://api.example.com/explicit.bin", {
    headers: nativeHeaders,
    responseType: "arraybuffer",
  });

  assert.equal(fixture.calls[0].header.authorization, "Basic abc");
  assert.equal(fixture.calls[0].header.accept, "text/plain");
  assert.equal(fixture.calls[0].responseType, "arraybuffer");
}

async function testStreamErrorsAndZeroStatusRemainObservable() {
  const fixture = await loadFetchFixture();
  const failure = new Error("stream failed");
  const stream = new fixture.ReadableStream({
    start(controller) { controller.error(failure); },
  });
  await assert.rejects(stream.getReader().read(), (error) => error === failure);

  const response = new fixture.Response(null, { status: 0 });
  assert.equal(response.status, 0);
  assert.equal(response.ok, false);
}

async function testZeroCopyArrayBufferAndReleaseOnConsume() {
  const fixture = await loadFetchFixture();
  const backing = new Uint8Array([10, 20, 30, 40]);
  const whole = new fixture.Response(backing);
  const wholeBuf = await whole.arrayBuffer();
  assert.equal(wholeBuf, backing.buffer, "full-buffer TypedArray must return underlying ArrayBuffer without copying");
  assert.equal(whole._raw, null, "consuming a Response must release its retained raw buffer");

  const sub = new fixture.Response(backing.subarray(1, 3));
  const subBuf = await sub.arrayBuffer();
  assert.notEqual(subBuf, backing.buffer, "partial TypedArray view must slice to its exact window");
  assert.deepEqual([...new Uint8Array(subBuf)], [20, 30]);
}

await testTupleHeadersPreserveCredentialsAndBinaryNegotiation();
await testNativeHeadersAndExplicitArrayBufferAreAccepted();
await testStreamErrorsAndZeroStatusRemainObservable();
await testZeroCopyArrayBufferAndReleaseOnConsume();

console.log("fetch_headers.test.mjs: ok");
