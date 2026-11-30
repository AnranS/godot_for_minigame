/**
 * Godot engine loader for mini games.
 *
 * Handles: loading screen → engine subpackage → boot Godot → FS restore → auto-sync.
 */

import "./libs/godot";
import { BRIDGE_GLOBAL_NAME, GodotSDK } from "./libs/sdk";
import { waitForImage } from "./image_loader";
import { PlatformRuntime } from "./platform_runtime";

const _api = PlatformRuntime.requireCapabilities(
  ["canvas", "fileSystem", "image", "lifecycle", "subpackage", "windowInfo"],
  "engine loader",
);
const _global = PlatformRuntime.global;
const _DEBUG = !!_global.__godotDebug;
function _debugLog(...args) {
  if (_DEBUG) console.log(...args);
}

const LoaderConfig = {
  logo: "images/logo.png",
  background: "images/background.png",
  iconWidth: 128,
  iconHeight: 128,
  backgroundColor: "#282c34",
  loadingBarHeight: 20,
  loadingBarColor: "#478CBF",
  loadingBarBgColor: "#444",
};

const fallbackCrypto = {
  // Compatibility fallback only. Preserve a native crypto implementation
  // whenever the host provides one.
  getRandomValues(view) {
    for (let i = 0; i < view.length; i++) view[i] = Math.floor(Math.random() * 256);
    return view;
  },
};

class FakeBlob {
  constructor(data, opts) {
    this.data = data || [];
    this.type = opts?.type || "";
    this.size = this.data.reduce((t, i) => t + (i.length || 0), 0);
  }
}

const godotSdk = new GodotSDK();
const _persistentWritebackEnabled = godotSdk.platform !== "tiktok";

function _safeSet(obj, key, value) {
  if (!obj) return false;
  try {
    const desc = Object.getOwnPropertyDescriptor(obj, key);
    if (desc && !desc.writable && !desc.configurable) return obj[key] === value;
    Object.defineProperty(obj, key, { value, configurable: true, writable: true });
  } catch (_) { /* read-only in this runtime — skip */ }
  return obj[key] === value;
}

if (!_global.crypto || typeof _global.crypto.getRandomValues !== "function") {
  _safeSet(_global, "crypto", fallbackCrypto);
}
if (!globalThis.crypto || typeof globalThis.crypto.getRandomValues !== "function") {
  _safeSet(globalThis, "crypto", fallbackCrypto);
}
_safeSet(_global, "Blob", FakeBlob);
const _bridgeTargets = [_global, globalThis];
if (_global.__adapter && _global.__adapter.window) {
  _bridgeTargets.push(_global.__adapter.window);
}
for (const target of [...new Set(_bridgeTargets)]) {
  if (!_safeSet(target, BRIDGE_GLOBAL_NAME, godotSdk)) {
    throw new Error(`[Loader] Cannot register versioned bridge ${BRIDGE_GLOBAL_NAME}`);
  }
  // Backward-compatible alias for projects that access the JavaScript object
  // directly. GDScript uses the versioned name and performs an ABI handshake.
  _safeSet(target, "godotSdk", godotSdk);
}

// Use __adapter.canvas which has properly wrapped addEventListener/getContext,
// even when GameGlobal.canvas is a non-configurable native getter that we can't replace.
const _canvas = (_global.__adapter && _global.__adapter.canvas) || _global.canvas || _api.createCanvas();
const _window = (_global.__adapter && _global.__adapter.window) || _global.window || globalThis;
_debugLog("[Loader] canvas source:", _global.__adapter?.canvas ? "__adapter.canvas" : "GameGlobal.canvas");
_debugLog("[Loader] canvas.addEventListener:", typeof _canvas.addEventListener);

class Loader {
  constructor(config) {
    this.config = { ...LoaderConfig, ...config };
    const info = PlatformRuntime.getSystemInfo();
    const loadingDpr = Math.max(
      1,
      Number(info.pixelRatio ?? info.devicePixelRatio)
        || Number(_window.devicePixelRatio)
        || 1,
    );
    this.progress = 0;
    this.state = "idle";
    this.engine = null;
    this._loadPromise = null;
    this._syncTimer = null;
    this._syncPromise = null;
    this._hideSyncPending = false;
    this._hideSyncHandler = null;
    this._loadingResizeHandler = null;
    this._loadingSurfaceCleaned = false;

    this.screenCtx = _canvas.getContext("webgl2");
    this.loadingCanvas = _api.createCanvas();
    this.loadingCtx = this.loadingCanvas.getContext("2d");
    if (!this.screenCtx || !this.loadingCtx) {
      throw new Error("[Loader] WebGL2 and 2D canvas contexts are required");
    }
    this.loadingDpr = loadingDpr;
    this._syncLoadingSurfaceSize();
    // The adapter owns the main canvas backing size. Do not rewrite it after
    // creating WebGL: collapsing it to logical pixels would discard the real
    // DPR and make Godot's entire framebuffer blurry on high-DPI devices.
    this.bgImage = _api.createImage();
    this.bgImage.src = this.config.background;
    this.logoImage = _api.createImage();
    this.logoImage.src = this.config.logo;

    const [tex, clean] = this._initWebgl();
    this.screenTexture = tex;
    this.cleanWebgl = clean;
    if (typeof _window.addEventListener === "function") {
      this._loadingResizeHandler = () => {
        if (!this._loadingSurfaceCleaned && this.state !== "disposed") {
          this._drawLoading();
        }
      };
      _window.addEventListener("resize", this._loadingResizeHandler);
    }
  }

  async loadSubpackages() {
    _debugLog("[Loader] await loadSubpackage('engine')...");
    await new Promise((resolve, reject) => {
      _api.loadSubpackage({ name: "engine", success: resolve, fail: reject });
    });
    _debugLog("[Loader] await loadSubpackage('engine') done");
    this._step();
  }

  _step() {
    if (this._loadingSurfaceCleaned || this.state === "disposed") return;
    this.progress = Math.min(this.progress + 1, 3);
    this._drawLoading();
  }

  _syncLoadingSurfaceSize() {
    const width = Math.max(1, Number(_window.innerWidth) || 1);
    const height = Math.max(1, Number(_window.innerHeight) || 1);
    const pixelWidth = Math.max(1, Math.round(width * this.loadingDpr));
    const pixelHeight = Math.max(1, Math.round(height * this.loadingDpr));
    if (this.loadingCanvas.width !== pixelWidth || this.loadingCanvas.height !== pixelHeight) {
      this.loadingCanvas.width = pixelWidth;
      this.loadingCanvas.height = pixelHeight;
      if (typeof this.loadingCtx.setTransform === "function") {
        this.loadingCtx.setTransform(this.loadingDpr, 0, 0, this.loadingDpr, 0, 0);
      } else {
        this.loadingCtx.scale(this.loadingDpr, this.loadingDpr);
      }
    }
    return { width, height };
  }

  _drawLoading() {
    if (this._loadingSurfaceCleaned || this.state === "disposed") return;
    const ctx = this.loadingCtx;
    const size = this._syncLoadingSurfaceSize();
    const w = size.width, h = size.height;

    ctx.fillStyle = this.config.backgroundColor;
    ctx.fillRect(0, 0, w, h);
    if (this.bgImage.complete) ctx.drawImage(this.bgImage, 0, 0, w, h);
    if (this.logoImage.complete) {
      const iw = this.config.iconWidth, ih = this.config.iconHeight;
      ctx.drawImage(this.logoImage, (w - iw) / 2, h / 3 - ih / 3, iw, ih);
    }

    const barW = w - 48, barX = (w - barW) / 2, barY = h - this.config.loadingBarHeight / 2 - 100;
    const pct = this.progress / 3;
    ctx.fillStyle = this.config.loadingBarBgColor;
    ctx.fillRect(barX, barY, barW, this.config.loadingBarHeight);
    ctx.fillStyle = this.config.loadingBarColor;
    ctx.fillRect(barX, barY, pct * barW, this.config.loadingBarHeight);
    ctx.font = "16px sans-serif"; ctx.fillStyle = "#fff"; ctx.textAlign = "center";
    ctx.fillText(`${(pct * 100).toFixed(1)}%`, w / 2, barY + this.config.loadingBarHeight - 4);

    this._blit();
  }

  _initWebgl() {
    const gl = this.screenCtx;
    const vsSrc = `attribute vec4 a_position; attribute vec2 a_texCoord; varying vec2 v_texCoord;
      void main() { gl_Position = a_position; v_texCoord = a_texCoord; }`;
    const fsSrc = `precision mediump float; varying vec2 v_texCoord; uniform sampler2D u_texture;
      void main() { gl_FragColor = texture2D(u_texture, v_texCoord); }`;
    const compile = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); return s; };
    const vs = compile(gl.VERTEX_SHADER, vsSrc), fs = compile(gl.FRAGMENT_SHADER, fsSrc);
    const prog = gl.createProgram(); gl.attachShader(prog, vs); gl.attachShader(prog, fs); gl.linkProgram(prog); gl.useProgram(prog);

    const verts = new Float32Array([-1,1,0,0, -1,-1,0,1, 1,-1,1,1, -1,1,0,0, 1,-1,1,1, 1,1,1,0]);
    const buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.bufferData(gl.ARRAY_BUFFER, verts, gl.STATIC_DRAW);
    const posL = gl.getAttribLocation(prog, "a_position");
    const texL = gl.getAttribLocation(prog, "a_texCoord");
    if (posL < 0 || texL < 0) throw new Error("[Loader] loading shader attributes are unavailable");
    gl.vertexAttribPointer(posL, 2, gl.FLOAT, false, 16, 0); gl.enableVertexAttribArray(posL);
    gl.vertexAttribPointer(texL, 2, gl.FLOAT, false, 16, 8); gl.enableVertexAttribArray(texL);

    const tex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    // The viewport belongs to the destination framebuffer. Read its actual
    // size instead of assuming that either canvas has a particular DPR.
    gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);

    const clean = () => {
      gl.disableVertexAttribArray(posL);
      if (texL !== posL) gl.disableVertexAttribArray(texL);
      gl.bindBuffer(gl.ARRAY_BUFFER, null); gl.bindTexture(gl.TEXTURE_2D, null);
      gl.useProgram(null);
      gl.deleteBuffer(buf); gl.deleteTexture(tex);
      gl.deleteShader(vs); gl.deleteShader(fs); gl.deleteProgram(prog);
    };
    return [tex, clean];
  }

  _blit() {
    const gl = this.screenCtx;
    // The host may resize the visible canvas while subpackages are loading.
    // Always bind the blit to the current destination size.
    gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
    gl.bindTexture(gl.TEXTURE_2D, this.screenTexture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this.loadingCanvas);
    gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
  }

  load() {
    if (this.state === "disposed") {
      return Promise.reject(new Error("[Loader] Cannot load after dispose()"));
    }
    if (!this._loadPromise) {
      this.state = "loading";
      this._loadPromise = this._loadOnce();
    }
    return this._loadPromise;
  }

  async _loadOnce() {
    try {
      _debugLog("[Loader] ▶ 开始加载流程");

      // Do not block engine subpackage download on splash image decoding.
      // Repaint the loading screen only if at least one splash image finishes
      // decoding asynchronously after the initial draw.
      const needImageRepaint = !this.bgImage.complete || !this.logoImage.complete;
      const imagesPromise = needImageRepaint
        ? Promise.all([
            waitForImage(this.bgImage),
            waitForImage(this.logoImage),
          ]).then(() => {
            if (!this._loadingSurfaceCleaned && this.state !== "disposed") {
              this._drawLoading();
            }
          })
        : Promise.resolve();

      _debugLog("[Loader] 1/6 并行加载启动图与引擎子包...");
      this._step();
      await this.loadSubpackages();
      this._assertNotDisposed();

      _debugLog("[Loader] 2/6 子包加载完成，初始化引擎...");
      this._step();
      const _Engine = _global.Engine || globalThis.Engine || null;
      _debugLog("[Loader]     Engine 类:", _Engine ? "已找到" : "未找到!");
      if (!_Engine) throw new Error("Engine not found – godot.js may not have loaded correctly");
      const engine = new _Engine();
      _global.engine = engine;
      this.engine = engine;
      godotSdk.set_engine(engine);

      const executable = "engine/godot";
      const mainPack = "engine/godot.zip";
      const persistentPaths = ["/userfs"];
      const engineConfig = {
        canvas: _canvas,
        executable,
        mainPack,
        args: [],
        // This template is built without IDBFS. Passing the Web default
        // ['/userfs'] into Engine.init() attempts to mount a missing backend.
        persistentPaths: [],
      };
      if (!engine.config || typeof engine.config.update !== "function"
          || typeof engine.init !== "function"
          || typeof engine.preloadFile !== "function"
          || typeof engine.start !== "function") {
        throw new Error("Engine does not expose the staged init/preload/start API required for persistent restore");
      }
      engine.config.update(engineConfig);
      const configuredArgs = Array.isArray(engine.config.args) ? engine.config.args.slice() : [];
      engine.config.args = ["--main-pack", mainPack, ...configuredArgs];

      _debugLog("[Loader] 3/6 并行初始化引擎、预加载主包与读取持久目录...");
      const [, , preloadedPersistent] = await Promise.all([
        engine.init(executable),
        engine.preloadFile(mainPack, mainPack),
        godotSdk.preloadPersistentPaths(persistentPaths),
      ]);
      this._assertNotDisposed();

      _debugLog("[Loader] 4/6 写入 /userfs 持久文件系统条目...");
      const restored = await godotSdk.applyPreloadedPersistentPaths(preloadedPersistent);
      _debugLog(`[Loader]     已恢复 ${restored.entries || 0} 个持久文件系统条目`);
      this._assertNotDisposed();

      _debugLog("[Loader] 5/6 启动 Godot...");
      _debugLog("[Loader]     canvas:", _canvas ? `${_canvas.width}x${_canvas.height}` : "null");
      if (_DEBUG) {
        const ctx = _canvas.getContext("webgl2");
        _debugLog("[Loader]     WebGL2 context:", ctx ? "OK" : "FAILED (null)");
        if (ctx) {
          _debugLog("[Loader]     GL_RENDERER:", ctx.getParameter?.(ctx.RENDERER));
          _debugLog("[Loader]     GL_VERSION:", ctx.getParameter?.(ctx.VERSION));
        }
      }

      // Engine.start() copies preloaded files and immediately invokes callMain.
      // Release the loading renderer before callMain lets Godot take ownership
      // of this same cached WebGL context. Cleaning it afterwards can invalidate
      // state that Godot has already cached for its first frame.
      this._cleanupLoadingSurface();
      // Restoring above therefore guarantees user:// is ready before GDScript.
      await engine.start();
      this._assertNotDisposed();
      void imagesPromise;

      _debugLog("[Loader] 6/6 engine.start() 完成，设置文件同步...");
      if (_persistentWritebackEnabled) {
        this._syncTimer = _window.setInterval(() => {
          this._flushPersistentFiles("interval");
        }, 5000);
        this._hideSyncHandler = () => { this._flushPersistentFiles("hide"); };
        _api.onHide(this._hideSyncHandler);
      } else {
        _debugLog("[Loader]     TikTok Native persistent writeback disabled; read-only restore remains enabled");
      }
      this.state = "running";
      _debugLog("[Loader] ✓ 加载完成，游戏已启动");
      return engine;
    } catch (err) {
      if (this.state !== "disposed") this.state = "failed";
      this._cleanupLoadingSurface();
      console.error("[Loader] ✗ 加载失败:", err);
      if (err && err.stack) console.error("[Loader] Stack:", err.stack);
      throw err;
    }
  }

  _assertNotDisposed() {
    if (this.state === "disposed") throw new Error("[Loader] Load was disposed");
  }

  _flushPersistentFiles(reason) {
    if (this._syncPromise) {
      // A hide event may arrive after the current snapshot was captured. Keep
      // one pending follow-up so the returned promise includes the latest save.
      if (reason === "hide") this._hideSyncPending = true;
      return this._syncPromise;
    }
    const flush = async () => {
      let result = false;
      let currentReason = reason;
      do {
        this._hideSyncPending = false;
        try { result = await godotSdk.syncfs(); }
        catch (error) { console.error(`[sync:${currentReason}]`, error); result = false; }
        currentReason = "hide";
      } while (this._hideSyncPending && this.state !== "disposed");
      return result;
    };
    const operation = flush();
    this._syncPromise = operation.then((result) => {
      this._syncPromise = null;
      return result;
    }, (error) => {
      this._syncPromise = null;
      throw error;
    });
    return this._syncPromise;
  }

  _cleanupLoadingSurface() {
    if (this._loadingSurfaceCleaned) return;
    this._loadingSurfaceCleaned = true;
    if (this._loadingResizeHandler !== null && typeof _window.removeEventListener === "function") {
      try { _window.removeEventListener("resize", this._loadingResizeHandler); } catch (_) {}
    }
    this._loadingResizeHandler = null;
    try { this.cleanWebgl(); } catch (_) {}
    // clearRect only clears pixels; it keeps the high-DPR backing store alive.
    // Release the loading-only surface without resizing Godot's main canvas.
    if (this.loadingCanvas && this.loadingCanvas !== _canvas) {
      try { this.loadingCanvas.width = 1; this.loadingCanvas.height = 1; } catch (_) {}
    }
    this.loadingCanvas = null;
    this.loadingCtx = null;
    this.bgImage = null;
    this.logoImage = null;
    this.screenTexture = null;
    this.screenCtx = null;
    this.cleanWebgl = null;
  }

  dispose() {
    if (this.state === "disposed") return;
    if (this._syncTimer !== null) {
      _window.clearInterval(this._syncTimer);
      this._syncTimer = null;
    }
    if (this._hideSyncHandler !== null && typeof _api.offHide === "function") {
      try { _api.offHide(this._hideSyncHandler); } catch (_) {}
    }
    this._hideSyncHandler = null;
    if (this.engine && typeof this.engine.requestQuit === "function") {
      try { this.engine.requestQuit(); } catch (_) {}
    }
    if (_global.engine === this.engine) _safeSet(_global, "engine", null);
    this._cleanupLoadingSurface();
    this.state = "disposed";
  }
}

export default Loader;
