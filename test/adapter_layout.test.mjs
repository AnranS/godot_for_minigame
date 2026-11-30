import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const projectRoot = path.resolve(import.meta.dirname, "..");
const adapterPath = path.join(projectRoot, "addons/godot_mini_game/templates/common/adapter.js");
const runtimePath = path.join(projectRoot, "addons/godot_mini_game/templates/common/js/platform_runtime.js");
const webGLDefaults = {
  alpha: false,
  antialias: false,
  depth: true,
  stencil: false,
  premultipliedAlpha: true,
  preserveDrawingBuffer: false,
};

function moduleUrl(source) {
  return `data:text/javascript;charset=utf-8,${encodeURIComponent(source)}#${Date.now()}-${Math.random()}`;
}

function makeCanvas() {
  const listeners = new Map();
  return {
    width: 0,
    height: 0,
    style: {},
    contextCalls: [],
    getContext(type, attrs) {
      this.contextCalls.push({ type, attrs });
      const ctx = { type, canvas: this };
      if (type === "webgl" || type === "webgl2") {
        ctx.getContextAttributes = () => ({ ...attrs });
      }
      return ctx;
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = listeners.get(type) || [];
      const idx = list.indexOf(fn);
      if (idx !== -1) list.splice(idx, 1);
    },
  };
}

function installMiniGameGlobals(platform = "wechat", options = {}) {
  const callbacks = {};
  const mainCanvas = makeCanvas();
  const windowInfo = {
    platform: "devtools",
    language: "en",
    windowWidth: 390,
    windowHeight: 844,
    screenWidth: 390,
    screenHeight: 844,
    pixelRatio: 3,
  };
  const hostCrypto = { getRandomValues(view) { return view; } };

  globalThis.GameGlobal = { canvas: mainCanvas, crypto: hostCrypto, __platform: platform };
  globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
  globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
  const api = {
    env: { USER_DATA_PATH: "/tmp" },
    getWindowInfo() { return { ...windowInfo }; },
    getSystemInfoSync() { return { ...windowInfo }; },
    getFileSystemManager() { return { writeFileSync() {} }; },
    createCanvas: makeCanvas,
    createImage() { return {}; },
    getStorageSync() { return null; },
    setStorageSync() {},
    removeStorageSync() {},
    clearStorageSync() {},
    getStorageInfoSync() {
      return options.getStorageInfoSync ? options.getStorageInfoSync() : { keys: [] };
    },
    onTouchStart(fn) { callbacks.touchStart = fn; },
    onTouchMove(fn) { callbacks.touchMove = fn; },
    onTouchEnd(fn) { callbacks.touchEnd = fn; },
    onTouchCancel(fn) { callbacks.touchCancel = fn; },
    onWindowResize(fn) { callbacks.resize = fn; },
  };
  if (options.modernWindowInfoOnly) delete api.getSystemInfoSync;
  if (options.withoutTouchCancel) delete api.onTouchCancel;
  if (options.webAudio) api.createWebAudioContext = () => options.webAudio;
  delete globalThis.wx;
  delete globalThis.tt;
  delete globalThis.TTMinis;
  delete globalThis.__godotMiniGamePlatformRuntime;
  delete globalThis.PlatformRuntime;
  if (platform === "douyin") {
    globalThis.tt = api;
  } else if (platform === "tiktok") {
    if (options.gameGlobalProvider) globalThis.GameGlobal.TTMinis = { game: api };
    else globalThis.TTMinis = { game: api };
  } else {
    globalThis.wx = api;
  }
  if (options.wxAlias) globalThis.wx = options.wxAlias;
  if (options.ttAlias) globalThis.tt = options.ttAlias;
  delete globalThis.WXWebAssembly;
  delete globalThis.TTWebAssembly;

  return { callbacks, hostCrypto, mainCanvas };
}

async function loadAdapter() {
  const runtimeUrl = moduleUrl(fs.readFileSync(runtimePath, "utf8"));
  const source = fs.readFileSync(adapterPath, "utf8")
    .replace('"./js/platform_runtime"', JSON.stringify(runtimeUrl));
  await import(moduleUrl(source));
}

async function testMainCanvasUsesGodotWebGLDefaults() {
  const { mainCanvas } = installMiniGameGlobals();
  await loadAdapter();

  const canvas = globalThis.GameGlobal.__adapter.canvas;
  assert.deepEqual(mainCanvas.contextCalls, [{ type: "webgl2", attrs: webGLDefaults }]);
  const ctx = canvas.getContext("webgl2");
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (message) => warnings.push(message);
  try {
    assert.equal(canvas.getContext("webgl2", webGLDefaults), ctx);
    assert.deepEqual(warnings, []);

    // A host can choose different attributes from those it was given.
    ctx.getContextAttributes = () => ({ ...webGLDefaults, antialias: true });
    assert.equal(canvas.getContext("webgl2", { antialias: false }), ctx);
    assert.match(warnings[0], /antialias.*requested false, cached true/);

    delete ctx.getContextAttributes;
    assert.equal(canvas.getContext("webgl2", { alpha: true }), ctx);
    assert.match(warnings[1], /alpha.*requested true, cached false/);
    assert.equal(warnings.length, 2);
  } finally {
    console.warn = originalWarn;
  }
  assert.equal(mainCanvas.contextCalls.length, 1);
}

async function testBridgedCanvasUsesGodotWebGLDefaults() {
  const { mainCanvas } = installMiniGameGlobals();
  const bridgeCanvas = makeCanvas();
  let hostCanvas = mainCanvas;
  Object.defineProperty(globalThis.GameGlobal, "canvas", { get: () => hostCanvas });
  // Expose a distinct canvas after the adapter has selected the main canvas.
  const getWindowInfo = globalThis.wx.getWindowInfo;
  globalThis.wx.getWindowInfo = () => {
    hostCanvas = bridgeCanvas;
    return getWindowInfo();
  };
  await loadAdapter();

  const host = globalThis.GameGlobal;
  assert.equal(host.__adapter.canvas, mainCanvas);
  assert.equal(host.canvas, bridgeCanvas);
  const ctx = host.canvas.getContext("webgl2");
  assert.equal(host.canvas.getContext("webgl2", webGLDefaults), ctx);
  assert.deepEqual(bridgeCanvas.contextCalls, [{ type: "webgl2", attrs: webGLDefaults }]);
}

async function testCreatedCanvasForwardsContextAttributes() {
  installMiniGameGlobals();
  await loadAdapter();

  const { document } = globalThis.GameGlobal.__adapter;
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("webgl", { alpha: true });
  assert.deepEqual(ctx.getContextAttributes(), { ...webGLDefaults, alpha: true });

  const canvas2d = document.createElement("canvas");
  const attrs = { alpha: true };
  assert.equal(canvas2d.getContext("2d", attrs).type, "2d");
  assert.equal(canvas2d.contextCalls[0].attrs, attrs);
}

async function testCanvasSeparatesLogicalMetricsFromPhysicalBacking(platform) {
  const { hostCrypto, mainCanvas } = installMiniGameGlobals(platform);
  await loadAdapter();

  const adapter = globalThis.GameGlobal.__adapter;
  const rect = adapter.canvas.getBoundingClientRect();
  const expectedDpr = 3;

  assert.equal(mainCanvas.width, 390 * expectedDpr);
  assert.equal(mainCanvas.height, 844 * expectedDpr);
  assert.equal(adapter.window.innerWidth, 390);
  assert.equal(adapter.window.innerHeight, 844);
  assert.equal(adapter.window.devicePixelRatio, expectedDpr);
  assert.equal(adapter.window.navigator.maxTouchPoints, 10);
  assert.equal("ontouchstart" in adapter.window, true);
  assert.equal(Object.prototype.propertyIsEnumerable.call(adapter.window, "ontouchstart"), false);
  assert.equal("ontouchmove" in adapter.window, true);
  assert.equal("ontouchend" in adapter.window, true);
  assert.equal("ontouchcancel" in adapter.window, true);
  assert.equal(adapter.document.documentElement.clientWidth, 390);
  assert.equal(adapter.document.documentElement.clientHeight, 844);
  assert.equal(adapter.document.body.clientWidth, 390);
  assert.equal(adapter.document.body.clientHeight, 844);
  assert.equal(adapter.canvas.clientWidth, 390);
  assert.equal(adapter.canvas.clientHeight, 844);
  assert.equal(adapter.canvas.style.width, "390px");
  assert.equal(adapter.canvas.style.height, "844px");
  assert.equal(globalThis.GameGlobal.PlatformRuntime.platform, platform);
  assert.equal(globalThis.GameGlobal.crypto, hostCrypto);
  assert.equal(adapter.window.crypto, hostCrypto);
  assert.deepEqual(
    { x: rect.x, y: rect.y, width: rect.width, height: rect.height, right: rect.right, bottom: rect.bottom },
    { x: 0, y: 0, width: 390, height: 844, right: 390, bottom: 844 },
  );
  assert.equal(mainCanvas.width / rect.width, expectedDpr);
  assert.equal(mainCanvas.height / rect.height, expectedDpr);
}

async function testResizeKeepsMetricsInTheSameCoordinateSpace(platform) {
  const { callbacks, mainCanvas } = installMiniGameGlobals(platform);
  await loadAdapter();

  callbacks.resize({ size: { windowWidth: 430, windowHeight: 932 } });
  const adapter = globalThis.GameGlobal.__adapter;
  const rect = adapter.canvas.getBoundingClientRect();
  const expectedDpr = 3;

  assert.equal(mainCanvas.width, 430 * expectedDpr);
  assert.equal(mainCanvas.height, 932 * expectedDpr);
  assert.equal(adapter.window.innerWidth, 430);
  assert.equal(adapter.window.innerHeight, 932);
  assert.equal(adapter.window.devicePixelRatio, expectedDpr);
  assert.equal(adapter.document.documentElement.clientWidth, 430);
  assert.equal(adapter.document.documentElement.clientHeight, 932);
  assert.equal(adapter.canvas.clientWidth, 430);
  assert.equal(adapter.canvas.clientHeight, 932);
  assert.equal(rect.width, 430);
  assert.equal(rect.height, 932);
}

async function testTouchCoordinatesStayInCssPixels(platform) {
  const { callbacks } = installMiniGameGlobals(platform);
  await loadAdapter();

  const events = [];
  const { canvas } = globalThis.GameGlobal.__adapter;
  canvas.addEventListener("touchstart", (evt) => {
    events.push(evt.changedTouches[0]);
  });

  callbacks.touchStart({
    touches: [{ identifier: 7, clientX: 100, clientY: 200 }],
    changedTouches: [{ identifier: 7, clientX: 100, clientY: 200 }],
  });

  assert.equal(events.length, 1);
  assert.equal(events[0].clientX, 100);
  assert.equal(events[0].clientY, 200);
  const rect = canvas.getBoundingClientRect();
  // Godot scales logical client coordinates into backing-store pixels.
  assert.equal((events[0].clientX - rect.left) * canvas.width / rect.width, 300);
  assert.equal((events[0].clientY - rect.top) * canvas.height / rect.height, 600);
}

async function testCanonicalTapDoesNotDoubleDispatch(platform) {
  const { callbacks } = installMiniGameGlobals(platform);
  await loadAdapter();

  const eventTypes = [];
  const canvas = globalThis.GameGlobal.__adapter.canvas;
  for (const type of [
    "pointerdown", "mousedown", "touchstart",
    "pointerup", "mouseup", "touchend",
  ]) {
    canvas.addEventListener(type, () => eventTypes.push(type));
  }

  callbacks.touchStart({
    touches: [{ identifier: 0, screenX: 100, screenY: 200 }],
    changedTouches: [{ identifier: 0, screenX: 100, screenY: 200 }],
  });
  callbacks.touchEnd({
    touches: [],
    changedTouches: [{ identifier: 0, screenX: 100, screenY: 200 }],
  });

  assert.deepEqual(eventTypes, ["touchstart", "touchend"]);
}

async function testTouchStreamUsesCanonicalTouchPath(platform) {
  const { callbacks } = installMiniGameGlobals(platform);
  await loadAdapter();

  const eventTypes = [];
  const touchMoves = [];
  const canvas = globalThis.GameGlobal.__adapter.canvas;
  for (const type of [
    "pointerdown", "mousedown", "touchstart",
    "pointermove", "mousemove", "touchmove",
    "pointerup", "mouseup", "touchend",
  ]) {
    canvas.addEventListener(type, (evt) => {
      eventTypes.push(type);
      if (type === "touchmove") touchMoves.push(evt);
    });
  }

  callbacks.touchStart({
    touches: [{ identifier: 0, screenX: 100, screenY: 200 }],
    changedTouches: [{ identifier: 0, screenX: 100, screenY: 200 }],
  });
  callbacks.touchMove({
    touches: [{ identifier: 0, screenX: 115, screenY: 170 }],
    changedTouches: [{ identifier: 0, screenX: 115, screenY: 170 }],
  });
  callbacks.touchEnd({
    touches: [],
    changedTouches: [{ identifier: 0, screenX: 115, screenY: 170 }],
  });

  assert.deepEqual(eventTypes, [
    "touchstart", "touchmove", "touchend",
  ]);
  assert.equal(touchMoves[0].changedTouches[0].clientX, 115);
  assert.equal(touchMoves[0].changedTouches[0].clientY, 170);
}

async function testPointerFallbackCarriesRelativeMovement(platform) {
  const { callbacks } = installMiniGameGlobals(platform);
  await loadAdapter();

  const events = [];
  const canvas = globalThis.GameGlobal.__adapter.canvas;
  for (const type of [
    "pointerdown", "mousedown", "pointermove",
    "mousemove", "pointerup", "mouseup",
  ]) {
    canvas.addEventListener(type, (evt) => events.push(evt));
  }

  callbacks.touchStart({
    touches: [{ identifier: 0, screenX: 100, screenY: 200 }],
    changedTouches: [{ identifier: 0, screenX: 100, screenY: 200 }],
  });
  callbacks.touchMove({
    touches: [{ identifier: 0, screenX: 115, screenY: 170 }],
    changedTouches: [{ identifier: 0, screenX: 115, screenY: 170 }],
  });
  callbacks.touchEnd({
    touches: [],
    changedTouches: [{ identifier: 0, screenX: 115, screenY: 170 }],
  });

  assert.deepEqual(events.map((evt) => evt.type), [
    "pointerdown", "mousedown", "pointermove",
    "mousemove", "pointerup", "mouseup",
  ]);
  const pointerMove = events.find((evt) => evt.type === "pointermove");
  const mouseMove = events.find((evt) => evt.type === "mousemove");
  assert.equal(pointerMove.clientX, 115);
  assert.equal(pointerMove.clientY, 170);
  assert.equal(pointerMove.movementX, 15);
  assert.equal(pointerMove.movementY, -30);
  assert.equal(mouseMove.movementX, 15);
  assert.equal(mouseMove.movementY, -30);
}

async function testModernWindowInfoAndOptionalTouchCancel(platform) {
  const { mainCanvas } = installMiniGameGlobals(platform, {
    modernWindowInfoOnly: true,
    withoutTouchCancel: true,
  });
  await loadAdapter();

  assert.equal(mainCanvas.width, 1170);
  assert.equal(globalThis.GameGlobal.__adapter.window.navigator.platform, "devtools");
}

async function testLocalStorageEnumerationQuarantinesTikTokNative() {
  const tiktokCases = [
    {},
    { gameGlobalProvider: true },
    { wxAlias: {}, ttAlias: {} },
    { gameGlobalProvider: true, wxAlias: {}, ttAlias: {} },
  ];
  for (const providerOptions of tiktokCases) {
    let hostCalls = 0;
    installMiniGameGlobals("tiktok", {
      ...providerOptions,
      getStorageInfoSync() {
        hostCalls += 1;
        throw new Error("unsafe host method must not run");
      },
    });
    await loadAdapter();

    const storage = globalThis.GameGlobal.__adapter.window.localStorage;
    assert.equal(storage.length, 0);
    assert.equal(storage.key(0), null);
    assert.equal(hostCalls, 0, "TikTok localStorage enumeration must make zero host calls");
    assert.equal(globalThis.GameGlobal.PlatformRuntime.platform, "tiktok");
  }
}

async function testLocalStorageEnumerationStillWorksOnWeChatAndDouyin() {
  for (const platform of ["wechat", "douyin"]) {
    let hostCalls = 0;
    installMiniGameGlobals(platform, {
      getStorageInfoSync() {
        hostCalls += 1;
        return { keys: ["first", "second"] };
      },
    });
    await loadAdapter();

    const storage = globalThis.GameGlobal.__adapter.window.localStorage;
    assert.equal(storage.length, 2);
    assert.equal(storage.key(1), "second");
    assert.equal(hostCalls, 2, `${platform} localStorage enumeration must remain enabled`);
  }
}

async function testTiktokWebAssemblyShimCoversRuntimeRealms() {
  const standardWebAssembly = globalThis.WebAssembly;
  const instantiateCalls = [];
  installMiniGameGlobals("tiktok");
  globalThis.TTWebAssembly = {
    instantiate(source, imports) {
      instantiateCalls.push([source, imports]);
      return Promise.resolve({ instance: {}, module: {} });
    },
  };

  try {
    await loadAdapter();
    const shim = globalThis.WebAssembly;
    assert.notEqual(shim, standardWebAssembly);
    assert.equal(globalThis.GameGlobal.WebAssembly, shim);
    assert.equal(globalThis.GameGlobal.__adapter.window.WebAssembly, shim);

    const imports = { env: {} };
    await shim.instantiate(new Uint8Array([0]), imports);
    assert.deepEqual(instantiateCalls, [["engine/godot.wasm.br", imports]]);
  } finally {
    globalThis.WebAssembly = standardWebAssembly;
    delete globalThis.TTWebAssembly;
  }
}

await testMainCanvasUsesGodotWebGLDefaults();
await testBridgedCanvasUsesGodotWebGLDefaults();
await testCreatedCanvasForwardsContextAttributes();

for (const platform of ["wechat", "douyin", "tiktok"]) {
  await testCanvasSeparatesLogicalMetricsFromPhysicalBacking(platform);
  await testResizeKeepsMetricsInTheSameCoordinateSpace(platform);
  await testTouchCoordinatesStayInCssPixels(platform);
  await testCanonicalTapDoesNotDoubleDispatch(platform);
  await testTouchStreamUsesCanonicalTouchPath(platform);
  await testPointerFallbackCarriesRelativeMovement(platform);
  await testModernWindowInfoAndOptionalTouchCancel(platform);
}

async function testDevtoolsKeepsHostFrameAliasesAndSubpackageAlert() {
  installMiniGameGlobals("wechat");
  const host = globalThis.GameGlobal;
  // WeChat DevTools exposes these frame aliases as configurable accessors and
  // has no global alert; its subpackage loader reads window.alert, then
  // window.parent.__global.alert, to report completion.
  for (const key of ["self", "parent"]) {
    Object.defineProperty(host, key, { get: () => host, configurable: true, enumerable: true });
  }
  await loadAdapter();

  assert.equal(host.self, host, "DevTools self must stay the host frame");
  assert.equal(host.parent, host, "DevTools parent must stay the host frame");
  assert.equal(Object.prototype.hasOwnProperty.call(host, "alert"), false,
    "a global alert would swallow the DevTools subpackage completion message");
  assert.equal(host.window, host.__adapter.window, "an absent window is still provided");
  assert.equal(typeof host.__adapter.window.alert, "function", "Godot keeps the adapter alert");
  assert.equal(host.XMLHttpRequest, host.__adapter.window.XMLHttpRequest,
    "other browser globals are still installed");
}

function fakeHostWebAudio(calls, withScriptProcessor) {
  const host = {
    sampleRate: 48000,
    state: "running",
    currentTime: 0,
    destination: { channelCount: 2, maxChannelCount: 2, connect() {} },
    listener: {},
    createBuffer(channels, length) { calls.push("createBuffer"); return { numberOfChannels: channels, length, getChannelData: () => new Float32Array(length) }; },
    createBufferSource() { calls.push("createBufferSource"); return { connect: (dest) => dest, start() { calls.push("start"); } }; },
    resume() { return Promise.resolve(); },
  };
  if (withScriptProcessor) {
    host.createScriptProcessor = (size, inputs, outputs) => {
      calls.push(`createScriptProcessor:${size}:${inputs}:${outputs}`);
      return { bufferSize: size, connect: (dest) => dest, disconnect() {}, onaudioprocess: null };
    };
  }
  return host;
}

async function testScriptProcessorNeverTouchesHostAudioWithoutHostSupport() {
  // TikTok Native's WebAudio has no createScriptProcessor(). Emulating it
  // crashed the client on a real device, so the adapter must hand Godot an
  // inert stub and create no host buffers or sources at all.
  const calls = [];
  installMiniGameGlobals("tiktok", { webAudio: fakeHostWebAudio(calls, false) });
  await loadAdapter();
  const ctx = new globalThis.GameGlobal.__adapter.window.AudioContext();
  const node = ctx.createScriptProcessor(1024, 2, 2);
  let rendered = 0;
  node.onaudioprocess = () => { rendered++; };
  node.connect(ctx.destination);
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(node.bufferSize, 1024, "the stub still reports the requested buffer size");
  assert.equal(rendered, 0, "the stub never runs the mixer callback");
  assert.deepEqual(calls, [], "no host audio buffers or sources are created");
}

async function testScriptProcessorUsesTheHostImplementation() {
  const calls = [];
  installMiniGameGlobals("wechat", { webAudio: fakeHostWebAudio(calls, true) });
  await loadAdapter();
  const ctx = new globalThis.GameGlobal.__adapter.window.AudioContext();
  const node = ctx.createScriptProcessor(2048, 2, 2);
  assert.equal(node.bufferSize, 2048);
  assert.deepEqual(calls, ["createScriptProcessor:2048:2:2"], "the host's own ScriptProcessor drives the mixer");
}

async function testOptionalMaxDprCachedRectAndMonotonicPerfNow() {
  installMiniGameGlobals("wechat");
  globalThis.GameGlobal.__godotMaxDpr = 2;
  await loadAdapter();
  const { window, canvas } = globalThis.GameGlobal.__adapter;
  assert.equal(window.devicePixelRatio, 2, "__godotMaxDpr should cap DPR when explicitly requested");
  assert.equal(canvas.width, 780);
  assert.equal(canvas.height, 1688);

  const rect1 = canvas.getBoundingClientRect();
  const rect2 = canvas.getBoundingClientRect();
  assert.equal(rect1, rect2, "getBoundingClientRect should reuse the cached rect object");
  assert.equal(rect1.width, 390);
  assert.equal(rect1.height, 844);

  const t1 = window.performance.now();
  const t2 = window.performance.now();
  assert.ok(t2 >= t1, "performance.now() must be monotonic");
}

await testLocalStorageEnumerationQuarantinesTikTokNative();
await testLocalStorageEnumerationStillWorksOnWeChatAndDouyin();
await testTiktokWebAssemblyShimCoversRuntimeRealms();
await testDevtoolsKeepsHostFrameAliasesAndSubpackageAlert();
await testScriptProcessorNeverTouchesHostAudioWithoutHostSupport();
await testScriptProcessorUsesTheHostImplementation();
await testOptionalMaxDprCachedRectAndMonotonicPerfNow();

console.log("adapter_layout.test.mjs: ok");
