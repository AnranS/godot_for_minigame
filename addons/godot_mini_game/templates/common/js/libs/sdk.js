/**
 * GodotSDK — Mini-game platform bridge.
 *
 * Provides a unified API surface over the selected mini-game provider for
 * GDScript via JavaScriptBridge.
 * Exposed as `GameGlobal.godotSdk`.
 */

import {
  BRIDGE_ABI_VERSION,
  PlatformRuntime,
  RUNTIME_BRAND,
  RUNTIME_SCHEMA_VERSION,
} from "../platform_runtime";

const _api = PlatformRuntime.api;
const BRIDGE_BRAND = "godot-mini-game-bridge";
const BRIDGE_GLOBAL_NAME = "godotMiniGameBridgeV1";

// Best-effort error formatter. Default `console.warn("[SDK] ...", err)` outputs
// "[SDK] ... [object Object]" or "[SDK] ... {}" for proxy-wrapped platform error
// objects (BannerAd.onError, requestMidasPayment.fail, etc.), which is useless
// in DevTools. Pull the human-readable fields out first.
function _fmtErr(err) {
  if (err == null) return "(no error info)";
  if (typeof err === "string") return err;
  const parts = [];
  if (err.errCode !== undefined) parts.push(`code=${err.errCode}`);
  if (err.errMsg) parts.push(err.errMsg);
  else if (err.message) parts.push(err.message);
  if (parts.length === 0) {
    try { return JSON.stringify(err); } catch (_) { return String(err); }
  }
  return parts.join(" ");
}

// Returns a system-info-shaped object, preferring the new (non-deprecated)
// composed APIs introduced in WeChat base library 2.20+. Older versions still
// have getSystemInfoSync but it emits a deprecation notice on every call,
// polluting the console.
function _getSystemInfoModern() {
  if (_api.getDeviceInfo && _api.getWindowInfo && _api.getAppBaseInfo) {
    return Object.assign({},
      _api.getDeviceInfo(),
      _api.getWindowInfo(),
      _api.getAppBaseInfo());
  }
  return _api.getSystemInfoSync();
}

function _jsonSafe(value) {
  if (value === undefined || typeof value === "function") return "";
  try {
    const encoded = JSON.stringify(value);
    return encoded === undefined ? "" : encoded;
  } catch (_) {
    return String(value);
  }
}

function _jsonObject(value, fallback = {}) {
  if (value == null || value === "") return fallback;
  try {
    const parsed = (typeof value === "string") ? JSON.parse(value) : value;
    return (parsed && typeof parsed === "object" && !Array.isArray(parsed)) ? parsed : fallback;
  } catch (_) {
    return fallback;
  }
}

function _jsonArray(value, fallback = []) {
  if (value == null || value === "") return fallback;
  try {
    const parsed = (typeof value === "string") ? JSON.parse(value) : value;
    return Array.isArray(parsed) ? parsed : fallback;
  } catch (_) {
    return fallback;
  }
}

function _cloudValue(value) {
  if (typeof value === "string") return value;
  return _jsonSafe(value);
}

function _kvDataList(value) {
  if (value == null || value === "") return [];
  let parsed;
  try { parsed = (typeof value === "string") ? JSON.parse(value) : value; }
  catch (_) { return []; }

  if (Array.isArray(parsed)) {
    return parsed
      .filter((item) => item && typeof item === "object")
      .map((item) => ({ key: String(item.key || ""), value: _cloudValue(item.value) }))
      .filter((item) => item.key);
  }
  if (parsed && typeof parsed === "object") {
    return Object.entries(parsed).map(([key, val]) => ({
      key: String(key),
      value: _cloudValue(val),
    }));
  }
  return [];
}

function _platformPrefix() {
  return PlatformRuntime.apiPrefix;
}

function _unsupported(apiName) {
  return `${_platformPrefix()}.${apiName} is not supported`;
}

const TIKTOK_STORAGE_INFO_ERROR =
  "TTMinis.game.getStorageInfoSync is disabled on TikTok Native because it can crash the host process";

const TIKTOK_PUBLIC_FILE_SYSTEM_ERROR =
  "TTMinis.game FileSystemManager is not supported through the public bridge on TikTok Native because native calls can crash the host process";

const TIKTOK_PERSISTENT_WRITE_ERROR =
  "TTMinis.game persistent file-system writes are not supported on TikTok Native because they can crash the host process";

function _isBlockedTikTokStorageInfo(apiName) {
  return PlatformRuntime.platform === "tiktok" && apiName === "getStorageInfoSync";
}

function _isBlockedTikTokBattery(apiName) {
  return PlatformRuntime.platform === "tiktok"
    && (apiName === "getBatteryInfo" || apiName === "getBatteryInfoSync");
}

function _isBlockedTikTokPublicFileSystem(apiName) {
  return PlatformRuntime.platform === "tiktok"
    && (apiName === "fileSystemCall" || apiName === "getFileSystemManager");
}

function _isBlockedTikTokPersistentWrite() {
  return PlatformRuntime.platform === "tiktok";
}

function _tiktokBatteryUnsupported(apiName) {
  return `TTMinis.game.${apiName} is not supported on TikTok Native`;
}

function _num(value) {
  const n = Number(value);
  return isFinite(n) ? n : 0;
}

const _BASE64_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function _bytesToBase64(bytes) {
  if (!bytes || bytes.byteLength === 0) return "";
  if (typeof _api.arrayBufferToBase64 === "function") {
    try {
      const ab = (bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength)
        ? bytes.buffer
        : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
      const native = _api.arrayBufferToBase64(ab);
      if (typeof native === "string") return native;
    } catch (_) {}
  }
  if (typeof Buffer !== "undefined") {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
  }
  const len = bytes.byteLength;
  const parts = [];
  const chunkTriplets = 16384; // 48 KiB input -> 64 KiB output per chunk
  let i = 0;
  while (i < len) {
    const end = Math.min(len, i + chunkTriplets * 3);
    const fullEnd = end - ((end - i) % 3);
    let out = "";
    for (; i < fullEnd; i += 3) {
      const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
      out += _BASE64_CHARS[(n >>> 18) & 63]
        + _BASE64_CHARS[(n >>> 12) & 63]
        + _BASE64_CHARS[(n >>> 6) & 63]
        + _BASE64_CHARS[n & 63];
    }
    if (i < end) {
      const a = bytes[i];
      const b = i + 1 < end ? bytes[i + 1] : 0;
      const n = (a << 16) | (b << 8);
      out += _BASE64_CHARS[(n >>> 18) & 63]
        + _BASE64_CHARS[(n >>> 12) & 63]
        + (i + 1 < end ? _BASE64_CHARS[(n >>> 6) & 63] : "=")
        + "=";
      i = end;
    }
    parts.push(out);
  }
  return parts.length === 1 ? parts[0] : parts.join("");
}

function _arrayBufferBytes(value) {
  if (typeof ArrayBuffer === "undefined") return null;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView && ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  // Host APIs can hand back an ArrayBuffer from another realm, where
  // instanceof fails; the internal class tag still identifies it.
  if (Object.prototype.toString.call(value) === "[object ArrayBuffer]") {
    try { return new Uint8Array(value); } catch (_) {}
  }
  return null;
}

function _base64ToBytes(text) {
  if (typeof text !== "string") return null;
  const clean = text.replace(/[\s=]+/g, "");
  if (/[^A-Za-z0-9+/]/.test(clean) || clean.length % 4 === 1) return null;
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let buffer = 0;
  let bits = 0;
  let length = 0;
  for (let i = 0; i < clean.length; i += 1) {
    buffer = (buffer << 6) | _BASE64_CHARS.indexOf(clean[i]);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[length++] = (buffer >> bits) & 0xff;
    }
  }
  return out.subarray(0, length);
}

function _arrayBufferToBase64(value) {
  const bytes = _arrayBufferBytes(value);
  return bytes ? _bytesToBase64(bytes) : "";
}

function _normalizeFileSystemResult(res) {
  const data = res && res.data;
  const bytes = _arrayBufferBytes(data);
  if (!bytes) return res || {};
  const normalized = Object.assign({}, res || {});
  delete normalized.data;
  normalized.dataType = "arraybuffer";
  normalized.base64 = _arrayBufferToBase64(data);
  normalized.byteLength = bytes.byteLength;
  return normalized;
}

function _socketMessagePayload(data) {
  if (typeof data === "string") {
    return {
      data,
      dataJson: _jsonSafe({ dataType: "string", data }),
    };
  }
  const bytes = _arrayBufferBytes(data);
  if (bytes) {
    return {
      data: "",
      dataJson: _jsonSafe({
        dataType: "arraybuffer",
        base64: _arrayBufferToBase64(data),
        byteLength: bytes.byteLength,
      }),
    };
  }
  return {
    data: "",
    dataJson: _jsonSafe({ dataType: typeof data, data: _jsonSafe(data) }),
  };
}

function _normalizeCameraFrame(res) {
  const frame = Object.assign({}, res || {});
  const bytes = _arrayBufferBytes(frame.data);
  if (bytes) {
    delete frame.data;
    frame.dataType = "arraybuffer";
    frame.base64 = _arrayBufferToBase64(res.data);
    frame.byteLength = bytes.byteLength;
  }
  return frame;
}

function _normalizeRecorderEvent(eventName, res) {
  const data = Object.assign({}, res || {});
  if (eventName === "frameRecorded") {
    const bytes = _arrayBufferBytes(data.frameBuffer);
    if (bytes) {
      const frameBuffer = data.frameBuffer;
      data.frameBuffer = {
        dataType: "arraybuffer",
        base64: _arrayBufferToBase64(frameBuffer),
        byteLength: bytes.byteLength,
      };
    }
  }
  return data;
}

function _normalizeVideoDecoderFrame(frame) {
  if (!frame) return null;
  const data = Object.assign({}, frame || {});
  const bytes = _arrayBufferBytes(data.data);
  if (bytes) {
    const frameData = data.data;
    delete data.data;
    data.dataType = "arraybuffer";
    data.base64 = _arrayBufferToBase64(frameData);
    data.byteLength = bytes.byteLength;
  }
  return data;
}

function _reasonToString(reason) {
  if (reason == null) return "";
  if (typeof reason === "string") return reason;
  if (reason.message) return String(reason.message);
  return _fmtErr(reason);
}

function _fsCall(fs, method, options) {
  return new Promise((resolve, reject) => {
    const fn = fs && fs[method];
    if (typeof fn !== "function") {
      reject(new Error(`FileSystemManager.${method} is not supported`));
      return;
    }
    try {
      fn.call(fs, Object.assign({}, options || {}, {
        success: (res) => resolve(res || {}),
        fail: (err) => reject(err instanceof Error ? err : new Error(_fmtErr(err))),
      }));
    } catch (e) {
      reject(e);
    }
  });
}

function _isMissingHostPath(error) {
  return /\bENOENT\b|no such file|(?:file|directory)(?: does)? not exist/i.test(error.message);
}

function _normalizeVirtualPath(path) {
  const value = String(path || "").replace(/\\/g, "/");
  if (!value.startsWith("/")) throw new Error(`Persistent path must be absolute: ${value}`);
  const parts = [];
  for (const part of value.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") throw new Error(`Persistent path cannot contain '..': ${value}`);
    parts.push(part);
  }
  return `/${parts.join("/")}`;
}

// SHA-256 round constants (FIPS 180-4), allocated once per runtime.
const _SHA256_K = new Int32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);
const _SHA256_CHUNK_BYTES = 65536;

// Compresses the whole 64-byte blocks in bytes[offset, end) into state.
// Rotations are written inline: iOS mini-game hosts may run JavaScriptCore
// without a JIT, where helper calls dominate the cost of every round.
function _sha256Blocks(state, words, bytes, offset, end) {
  let h0 = state[0], h1 = state[1], h2 = state[2], h3 = state[3];
  let h4 = state[4], h5 = state[5], h6 = state[6], h7 = state[7];
  for (let p = offset; p < end; p += 64) {
    for (let i = 0, q = p; i < 16; i++, q += 4) {
      words[i] = (bytes[q] << 24) | (bytes[q + 1] << 16) | (bytes[q + 2] << 8) | bytes[q + 3];
    }
    for (let i = 16; i < 64; i++) {
      const x = words[i - 15], y = words[i - 2];
      // σ0(x) + σ1(y)
      words[i] = (words[i - 16] + words[i - 7]
        + (((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3))
        + (((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10))) | 0;
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (let i = 0; i < 64; i++) {
      // Σ1(e) + Ch(e, f, g)
      const t1 = (h + (((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7)))
        + ((e & f) ^ (~e & g)) + _SHA256_K[i] + words[i]) | 0;
      // Σ0(a) + Maj(a, b, c)
      const t2 = ((((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10)))
        + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      h = g; g = f; f = e; e = (d + t1) | 0;
      d = c; c = b; b = a; a = (t1 + t2) | 0;
    }
    h0 = (h0 + a) | 0; h1 = (h1 + b) | 0; h2 = (h2 + c) | 0; h3 = (h3 + d) | 0;
    h4 = (h4 + e) | 0; h5 = (h5 + f) | 0; h6 = (h6 + g) | 0; h7 = (h7 + h) | 0;
  }
  state[0] = h0; state[1] = h1; state[2] = h2; state[3] = h3;
  state[4] = h4; state[5] = h5; state[6] = h6; state[7] = h7;
}

// Builds the final one or two padded blocks: trailing bytes, 0x80, zeros, and
// the 64-bit big-endian message length in bits.
function _sha256Tail(bytes, offset) {
  const length = bytes.byteLength;
  const remaining = length - offset;
  const tail = new Uint8Array(remaining < 56 ? 64 : 128);
  tail.set(bytes.subarray(offset));
  tail[remaining] = 0x80;
  const high = Math.floor(length / 0x20000000);
  const low = length << 3;
  const end = tail.length;
  tail[end - 8] = high >>> 24; tail[end - 7] = high >>> 16; tail[end - 6] = high >>> 8; tail[end - 5] = high;
  tail[end - 4] = low >>> 24; tail[end - 3] = low >>> 16; tail[end - 2] = low >>> 8; tail[end - 1] = low;
  return tail;
}

class GodotSDK {

  constructor() {
    const info = PlatformRuntime.getBridgeInfo();
    this.abiVersion = BRIDGE_ABI_VERSION;
    this.platform = info.platform;
    this.capabilities = info.capabilities;
    this.bridgeInfo = Object.freeze({
      brand: BRIDGE_BRAND,
      globalName: BRIDGE_GLOBAL_NAME,
      abiVersion: BRIDGE_ABI_VERSION,
      runtimeBrand: RUNTIME_BRAND,
      runtimeSchemaVersion: RUNTIME_SCHEMA_VERSION,
      platform: info.platform,
      capabilities: info.capabilities,
    });
  }

  getBridgeInfo() { return _jsonSafe(this.bridgeInfo); }

  validateBridge(expectedAbi, requiredMethodsJson = "[]") {
    let requiredMethods = [];
    try {
      const parsed = JSON.parse(requiredMethodsJson || "[]");
      if (Array.isArray(parsed)) requiredMethods = parsed.map(String);
    } catch (_) {
      return _jsonSafe({ ok: false, error: "required bridge methods must be a JSON array" });
    }
    const missingMethods = requiredMethods.filter((name) => typeof this[name] !== "function");
    const abiMatches = Number(expectedAbi) === BRIDGE_ABI_VERSION;
    return _jsonSafe({
      ok: abiMatches && missingMethods.length === 0,
      error: !abiMatches
        ? `Bridge ABI ${BRIDGE_ABI_VERSION} does not match expected ABI ${expectedAbi}`
        : missingMethods.length > 0
          ? `Bridge is missing required methods: ${missingMethods.join(", ")}`
          : "",
      missingMethods,
      bridgeInfo: this.bridgeInfo,
    });
  }

  // ── Engine binding ──────────────────────────────────────────────

  set_engine(engine) { this.engine = engine; }

  // ── Generic platform API bridge ─────────────────────────────────

  callApi(apiName, paramsJson, callback, completionMode = "auto") {
    if (!["auto", "async", "sync"].includes(completionMode)) {
      callback(apiName || "", false, "", "Invalid API completion mode: expected auto, async, or sync");
      return;
    }
    if (!/^[A-Za-z_$][\w$]*$/.test(apiName || "")) {
      callback(apiName || "", false, "", "Invalid API name");
      return;
    }
    if (_isBlockedTikTokStorageInfo(apiName)) {
      callback(apiName, false, "", TIKTOK_STORAGE_INFO_ERROR);
      return;
    }
    if (_isBlockedTikTokPublicFileSystem(apiName)) {
      callback(apiName, false, "", TIKTOK_PUBLIC_FILE_SYSTEM_ERROR);
      return;
    }
    const fn = _api[apiName];
    if (typeof fn !== "function") {
      callback(apiName, false, "", _unsupported(apiName));
      return;
    }

    let params = {};
    try { params = paramsJson ? JSON.parse(paramsJson) : {}; }
    catch (_) { callback(apiName, false, "", "Invalid JSON params"); return; }

    let settled = false;
    const finish = (ok, data, err) => {
      if (settled) return;
      settled = true;
      callback(apiName, !!ok, ok ? _jsonSafe(data) : "", ok ? "" : _fmtErr(err));
    };

    try {
      const positional = params && Array.isArray(params._args) ? params._args : null;
      let result;
      if (positional) {
        result = fn.apply(_api, positional);
      } else {
        const opts = (params && typeof params === "object" && !Array.isArray(params)) ? { ...params } : {};
        opts.success = (res) => finish(true, res || {});
        opts.fail = (err) => finish(false, null, err);
        opts.complete = (res) => {
          if (!settled && res && typeof res.errMsg === "string" && res.errMsg.includes(":fail")) {
            finish(false, null, res);
          }
        };
        result = fn.call(_api, opts);
      }

      const returnsTask = ["request", "downloadFile", "uploadFile", "connectSocket",
        "loadSubpackage", "preDownloadSubpackage"].includes(apiName)
        || (result && typeof result.abort === "function");
      if (result && typeof result.then === "function") {
        result.then((res) => finish(true, res === undefined ? {} : res)).catch((err) => finish(false, null, err));
      } else if (completionMode === "sync"
        || (completionMode === "auto" && !returnsTask
          && (result !== undefined || apiName.endsWith("Sync")))) {
        // Task handles describe an in-flight operation, never its outcome.
        // Auto preserves synchronous getters (including names without Sync);
        // async explicitly waits for callbacks for otherwise ambiguous APIs.
        finish(true, result);
      }
    } catch (e) {
      finish(false, null, e);
    }
  }

  // ── Persistent Storage (sync) ───────────────────────────────────

  storageSet(key, value) {
    try { _api.setStorageSync(key, String(value)); }
    catch (e) { console.error("[SDK] storageSet:", e); }
  }

  storageGet(key, defaultValue) {
    try {
      const v = _api.getStorageSync(key);
      return (v !== undefined && v !== null && v !== "") ? String(v) : (defaultValue || "");
    } catch (e) { return defaultValue || ""; }
  }

  storageRemove(key) {
    try { _api.removeStorageSync(key); }
    catch (e) { console.error("[SDK] storageRemove:", e); }
  }

  storageClear() {
    try { _api.clearStorageSync(); }
    catch (e) { console.error("[SDK] storageClear:", e); }
  }

  storageGetAll() {
    if (_isBlockedTikTokStorageInfo("getStorageInfoSync")) {
      return JSON.stringify({
        supported: false,
        keys: [],
        error: TIKTOK_STORAGE_INFO_ERROR,
      });
    }
    try {
      const res = _api.getStorageInfoSync();
      return JSON.stringify({ keys: res.keys, size: res.currentSize, limit: res.limitSize });
    } catch (e) { return "{}"; }
  }

  // ── Auth / Login ────────────────────────────────────────────────

  login(callback) {
    _api.login({
      success: (res) => callback(res.code || "", ""),
      fail: (err) => callback("", _fmtErr(err)),
    });
  }

  getUserInfo(callback) {
    const handler = {
      desc: "用于完善用户资料",
      success: (res) => callback(JSON.stringify(res.userInfo || {}), ""),
      fail: (err) => callback("", _fmtErr(err)),
    };
    if (_api.getUserProfile) {
      _api.getUserProfile(handler);
    } else {
      _api.getUserInfo(handler);
    }
  }

  checkSession(callback) {
    _api.checkSession({
      success: () => callback(true, ""),
      fail: (err) => callback(false, _fmtErr(err) || "session expired"),
    });
  }

  // ── Privacy Authorization ──────────────────────────────────────

  getPrivacySetting(callback) {
    if (typeof _api.getPrivacySetting !== "function") {
      callback(false, "", "", _unsupported("getPrivacySetting"));
      return;
    }
    try {
      _api.getPrivacySetting({
        success: (res) => {
          const data = res || {};
          callback(!!data.needAuthorization, data.privacyContractName || "", _jsonSafe(data), "");
        },
        fail: (err) => callback(false, "", "", _fmtErr(err)),
      });
    } catch (e) {
      callback(false, "", "", _fmtErr(e));
    }
  }

  requirePrivacyAuthorize(callback) {
    if (typeof _api.requirePrivacyAuthorize !== "function") {
      callback(false, _unsupported("requirePrivacyAuthorize"));
      return;
    }
    try {
      _api.requirePrivacyAuthorize({
        success: () => callback(true, ""),
        fail: (err) => callback(false, _fmtErr(err)),
      });
    } catch (e) {
      callback(false, _fmtErr(e));
    }
  }

  openPrivacyContract(callback) {
    if (typeof _api.openPrivacyContract !== "function") {
      callback(false, _unsupported("openPrivacyContract"));
      return;
    }
    try {
      _api.openPrivacyContract({
        success: () => callback(true, ""),
        fail: (err) => callback(false, _fmtErr(err)),
      });
    } catch (e) {
      callback(false, _fmtErr(e));
    }
  }

  onNeedPrivacyAuthorization(callback) {
    if (typeof _api.onNeedPrivacyAuthorization !== "function") {
      callback("{}", _unsupported("onNeedPrivacyAuthorization"));
      return;
    }
    try {
      _api.onNeedPrivacyAuthorization((resolve, eventInfo) => {
        this._privacyResolve = resolve;
        callback(_jsonSafe(eventInfo || {}), "");
      });
    } catch (e) {
      callback("{}", _fmtErr(e));
    }
  }

  resolvePrivacyAuthorization(event, buttonId) {
    const chosen = event || "agree";
    if (!["exposureAuthorization", "agree", "disagree"].includes(chosen)) return false;
    if (typeof this._privacyResolve !== "function") return false;

    const payload = { event: chosen };
    if (chosen === "agree") {
      if (!buttonId) return false;
      payload.buttonId = buttonId;
    }

    try {
      this._privacyResolve(payload);
      if (chosen === "agree" || chosen === "disagree") this._privacyResolve = null;
      return true;
    } catch (e) {
      console.warn("[SDK] resolvePrivacyAuthorization:", _fmtErr(e));
      return false;
    }
  }

  // ── Settings / Authorization / Native Buttons / Account ────────

  getSetting(withSubscriptions, callback) {
    if (typeof _api.getSetting !== "function") {
      callback("", _unsupported("getSetting"));
      return;
    }
    try {
      _api.getSetting({
        withSubscriptions: !!withSubscriptions,
        success: (res) => callback(_jsonSafe(res || {}), ""),
        fail: (err) => callback("", _fmtErr(err)),
      });
    } catch (e) {
      callback("", _fmtErr(e));
    }
  }

  openSetting(withSubscriptions, callback) {
    if (typeof _api.openSetting !== "function") {
      callback("", _unsupported("openSetting"));
      return;
    }
    try {
      _api.openSetting({
        withSubscriptions: !!withSubscriptions,
        success: (res) => callback(_jsonSafe(res || {}), ""),
        fail: (err) => callback("", _fmtErr(err)),
      });
    } catch (e) {
      callback("", _fmtErr(e));
    }
  }

  authorize(scope, callback) {
    if (typeof _api.authorize !== "function") {
      callback(scope || "", false, _unsupported("authorize"));
      return;
    }
    try {
      _api.authorize({
        scope: scope || "",
        success: () => callback(scope || "", true, ""),
        fail: (err) => callback(scope || "", false, _fmtErr(err)),
      });
    } catch (e) {
      callback(scope || "", false, _fmtErr(e));
    }
  }

  _nativeButtonDef(buttonType) {
    switch (buttonType || "") {
      case "userInfo":
        return { type: "userInfo", createApi: "createUserInfoButton", objectName: "UserInfoButton" };
      case "openSetting":
        return { type: "openSetting", createApi: "createOpenSettingButton", objectName: "OpenSettingButton" };
      case "gameClub":
        return { type: "gameClub", createApi: "createGameClubButton", objectName: "GameClubButton" };
      default:
        return null;
    }
  }

  _nativeButtonActionName(def, action) {
    if (!def) return action || "";
    return `${def.objectName}.${action}`;
  }

  _nativeButtonTapError(res) {
    return (res && typeof res.errMsg === "string" && res.errMsg.includes(":fail")) ? _fmtErr(res) : "";
  }

  _createNativeButton(buttonType, optionsJson, callback, eventCallback) {
    const def = this._nativeButtonDef(buttonType);
    if (!def) {
      callback(buttonType || "", "createNativeButton", false, "", `Unsupported native button type: ${buttonType || ""}`);
      return;
    }
    if (typeof _api[def.createApi] !== "function") {
      callback(def.type, def.createApi, false, "", _unsupported(def.createApi));
      return;
    }

    const options = _jsonObject(optionsJson);
    try {
      this._nativeButtons = this._nativeButtons || {};
      const oldState = this._nativeButtons[def.type];
      if (oldState && oldState.button && typeof oldState.button.destroy === "function") {
        try { oldState.button.destroy(); } catch (_) {}
      }

      const button = _api[def.createApi](options) || null;
      if (!button) {
        callback(def.type, def.createApi, false, "", `${_platformPrefix()}.${def.createApi} returned no ${def.objectName}`);
        return;
      }

      const state = { button, tapListener: null, options };
      if (typeof button.onTap === "function" && typeof eventCallback === "function") {
        state.tapListener = (res) => {
          const data = res || {};
          eventCallback(def.type, _jsonSafe(data), this._nativeButtonTapError(data));
        };
        button.onTap(state.tapListener);
      }
      this._nativeButtons[def.type] = state;
      callback(def.type, def.createApi, true, _jsonSafe(options), "");
    } catch (e) {
      callback(def.type, def.createApi, false, "", _fmtErr(e));
    }
  }

  createUserInfoButton(optionsJson, callback, eventCallback) {
    return this._createNativeButton("userInfo", optionsJson, callback, eventCallback);
  }

  createOpenSettingButton(optionsJson, callback, eventCallback) {
    return this._createNativeButton("openSetting", optionsJson, callback, eventCallback);
  }

  createGameClubButton(optionsJson, callback, eventCallback) {
    return this._createNativeButton("gameClub", optionsJson, callback, eventCallback);
  }

  nativeButtonAction(buttonType, action, callback) {
    const def = this._nativeButtonDef(buttonType);
    if (!def) {
      callback(buttonType || "", action || "", false, "", `Unsupported native button type: ${buttonType || ""}`);
      return;
    }
    if (!["show", "hide", "destroy"].includes(action || "")) {
      callback(def.type, action || "", false, "", `Invalid native button action: ${action || ""}`);
      return;
    }

    const actionName = this._nativeButtonActionName(def, action);
    const state = this._nativeButtons && this._nativeButtons[def.type];
    if (!state || !state.button) {
      callback(def.type, actionName, false, "", `No active ${def.objectName}`);
      return;
    }
    if (typeof state.button[action] !== "function") {
      callback(def.type, actionName, false, "", `${actionName} is not supported`);
      return;
    }

    try {
      state.button[action]();
      if (action === "destroy") delete this._nativeButtons[def.type];
      callback(def.type, actionName, true, "{}", "");
    } catch (e) {
      callback(def.type, actionName, false, "", _fmtErr(e));
    }
  }

  stopNativeButtonTap(buttonType, callback) {
    const def = this._nativeButtonDef(buttonType);
    if (!def) {
      callback(buttonType || "", "offTap", false, "", `Unsupported native button type: ${buttonType || ""}`);
      return;
    }
    const actionName = this._nativeButtonActionName(def, "offTap");
    const state = this._nativeButtons && this._nativeButtons[def.type];
    if (!state || !state.button) {
      callback(def.type, actionName, false, "", `No active ${def.objectName}`);
      return;
    }
    if (typeof state.button.offTap !== "function") {
      callback(def.type, actionName, false, "", `${actionName} is not supported`);
      return;
    }

    try {
      if (!state.tapListener) {
        callback(def.type, actionName, true, "{}", "");
        return;
      }
      state.button.offTap(state.tapListener);
      state.tapListener = null;
      callback(def.type, actionName, true, "{}", "");
    } catch (e) {
      callback(def.type, actionName, false, "", _fmtErr(e));
    }
  }

  // ── Page Manager ───────────────────────────────────────────────

  _pageManagerAction(action, callback, run) {
    const operation = `PageManager.${action}`;
    if (PlatformRuntime.platform !== "wechat") {
      callback(operation, false, "", _unsupported("createPageManager"));
      return;
    }
    if (typeof _api.createPageManager !== "function") {
      callback(operation, false, '{"errCode":-2}', `${_unsupported("createPageManager")} (requires base library 3.6.7 or later)`);
      return;
    }

    const loadsPage = action === "load" || action === "show";
    // Listeners may be registered before the first load/show, so "on" also
    // creates the manager; "off" and "destroy" never create one.
    const createsManager = loadsPage || action === "on";
    const fail = (err) => {
      if (!err || typeof err !== "object") {
        callback(operation, false, "", _fmtErr(err));
        return;
      }
      const { errInfo, errMsg, message } = err;
      const data = Object.assign({}, err);
      const code = err.errCode ?? err.code;
      if (typeof code === "number" || (typeof code === "string" && code.trim())) {
        const number = Number(code);
        if (Number.isFinite(number)) data.errCode = number;
      }
      if (errInfo !== undefined) data.errInfo = errInfo;
      if (errMsg !== undefined) data.errMsg = errMsg;
      const details = _fmtErr({ ...data, message });
      const info = typeof errInfo === "string" ? errInfo : _jsonSafe(errInfo);
      callback(operation, false, _jsonSafe(data), info ? `${details} errInfo=${info}` : details);
    };

    let state = this._pageManager;
    let result;
    try {
      if (!state && createsManager) {
        const manager = _api.createPageManager();
        if (!manager) throw new Error("wx.createPageManager returned no PageManager");
        state = { manager, listeners: new Map(), pending: new Set(), destroying: false };
        this._pageManager = state;
      }
      if (!state) throw new Error("No active PageManager");
      if (state.destroying) throw new Error("PageManager is being destroyed");
      if (typeof state.manager[action] !== "function") throw new Error(`${operation} is not supported`);
      result = run(state);
    } catch (err) {
      fail(err);
      return;
    }

    const succeed = (data) => callback(operation, true, _jsonSafe(data ?? {}), "");
    if (!loadsPage) {
      succeed(result);
      return;
    }

    const finish = (complete, data) => {
      if (state.pending.delete(cancel)) complete(data);
    };
    const cancel = () => {
      if (state.pending.delete(cancel)) {
        callback(operation, false, "", "PageManager was destroyed before the operation completed");
      }
    };
    state.pending.add(cancel);
    const completion = Promise.resolve(result).then(
      (data) => finish(succeed, data),
      (err) => finish(fail, err),
    );
    if (this._pageManager !== state) cancel();
    return completion;
  }

  pageManagerLoad(optionsJson, callback) {
    return this._pageManagerAction("load", callback, ({ manager }) => manager.load(_jsonObject(optionsJson)));
  }

  pageManagerShow(optionsJson, callback) {
    return this._pageManagerAction("show", callback, ({ manager }) => manager.show(_jsonObject(optionsJson)));
  }

  pageManagerOn(eventName, callback, eventCallback) {
    this._pageManagerAction("on", callback, (state) => {
      if (state.listeners.has(eventName)) return;
      const listener = (payload) => {
        if (!state.destroying && state.listeners.get(eventName) === listener) {
          eventCallback(eventName, _jsonSafe(payload === undefined ? {} : payload));
        }
      };
      state.listeners.set(eventName, listener);
      try {
        state.manager.on(eventName, listener);
      } catch (err) {
        if (state.listeners.get(eventName) === listener) state.listeners.delete(eventName);
        throw err;
      }
    });
  }

  pageManagerOff(eventName, callback) {
    this._pageManagerAction("off", callback, ({ manager, listeners }) => {
      const listener = listeners.get(eventName);
      if (!listener) return;
      manager.off(eventName, listener);
      listeners.delete(eventName);
    });
  }

  pageManagerDestroy(callback) {
    let destroyed;
    this._pageManagerAction("destroy", callback, (state) => {
      state.destroying = true;
      try {
        state.manager.destroy();
      } catch (err) {
        state.destroying = false;
        throw err;
      }
      state.listeners.clear();
      this._pageManager = null;
      destroyed = state;
    });
    if (destroyed) {
      for (const cancel of destroyed.pending) cancel();
    }
  }

  // ── Debug Logging ──────────────────────────────────────────────

  _logArgs(argsJson) {
    if (argsJson == null || argsJson === "") return [];
    try {
      const parsed = (typeof argsJson === "string") ? JSON.parse(argsJson) : argsJson;
      return Array.isArray(parsed) ? parsed : [parsed];
    } catch (_) {
      return [String(argsJson)];
    }
  }

  setEnableDebug(enableDebug, callback) {
    if (typeof _api.setEnableDebug !== "function") {
      callback("setEnableDebug", false, "", _unsupported("setEnableDebug"));
      return;
    }
    let settled = false;
    const finish = (ok, data, err) => {
      if (settled) return;
      settled = true;
      callback("setEnableDebug", !!ok, ok ? _jsonSafe(data || {}) : "", ok ? "" : _fmtErr(err));
    };
    try {
      const result = _api.setEnableDebug({
        enableDebug: !!enableDebug,
        success: (res) => finish(true, res || {}),
        fail: (err) => finish(false, null, err),
      });
      if (result && typeof result.then === "function") {
        result.then((res) => finish(true, res || {})).catch((err) => finish(false, null, err));
      }
    } catch (e) {
      finish(false, null, e);
    }
  }

  getLogManager(level, callback) {
    if (typeof _api.getLogManager !== "function") {
      this._logManager = null;
      callback("getLogManager", false, "", _unsupported("getLogManager"));
      return;
    }
    const numericLevel = Number(level) === 1 ? 1 : 0;
    try {
      this._logManager = _api.getLogManager({ level: numericLevel }) || null;
      if (!this._logManager) {
        callback("getLogManager", false, "", `${_platformPrefix()}.getLogManager returned no LogManager`);
        return;
      }
      callback("getLogManager", true, _jsonSafe({ level: numericLevel }), "");
    } catch (e) {
      this._logManager = null;
      callback("getLogManager", false, "", _fmtErr(e));
    }
  }

  logManagerWrite(level, argsJson, callback) {
    const method = String(level || "");
    const action = `LogManager.${method}`;
    if (!["debug", "info", "log", "warn"].includes(method)) {
      callback(action, false, "", `Invalid LogManager level: ${method}`);
      return;
    }
    if (!this._logManager) {
      callback(action, false, "", "No active LogManager");
      return;
    }
    if (typeof this._logManager[method] !== "function") {
      callback(action, false, "", `${action} is not supported`);
      return;
    }
    const args = this._logArgs(argsJson);
    try {
      this._logManager[method].apply(this._logManager, args);
      callback(action, true, _jsonSafe({ args }), "");
    } catch (e) {
      callback(action, false, "", _fmtErr(e));
    }
  }

  getRealtimeLogManager(callback) {
    if (typeof _api.getRealtimeLogManager !== "function") {
      this._realtimeLogManager = null;
      this._realtimeLogger = null;
      callback("getRealtimeLogManager", false, "", _unsupported("getRealtimeLogManager"));
      return;
    }
    try {
      this._realtimeLogManager = _api.getRealtimeLogManager() || null;
      this._realtimeLogger = this._realtimeLogManager;
      if (!this._realtimeLogManager) {
        this._realtimeLogger = null;
        callback("getRealtimeLogManager", false, "", `${_platformPrefix()}.getRealtimeLogManager returned no RealtimeLogManager`);
        return;
      }
      callback("getRealtimeLogManager", true, "{}", "");
    } catch (e) {
      this._realtimeLogManager = null;
      this._realtimeLogger = null;
      callback("getRealtimeLogManager", false, "", _fmtErr(e));
    }
  }

  realtimeLogManagerWrite(level, argsJson, callback) {
    const method = String(level || "");
    const action = `RealtimeLogManager.${method}`;
    if (!["info", "warn", "error"].includes(method)) {
      callback(action, false, "", `Invalid RealtimeLogManager level: ${method}`);
      return;
    }
    const logger = this._realtimeLogger || this._realtimeLogManager;
    if (!logger) {
      callback(action, false, "", "No active RealtimeLogManager");
      return;
    }
    if (typeof logger[method] !== "function") {
      callback(action, false, "", `${action} is not supported`);
      return;
    }
    const args = this._logArgs(argsJson);
    try {
      logger[method].apply(logger, args);
      callback(action, true, _jsonSafe({ args }), "");
    } catch (e) {
      callback(action, false, "", _fmtErr(e));
    }
  }

  _realtimeLogManagerFilter(actionMethod, msg, callback) {
    const action = `RealtimeLogManager.${actionMethod}`;
    if (!this._realtimeLogManager) {
      callback(action, false, "", "No active RealtimeLogManager");
      return;
    }
    if (typeof this._realtimeLogManager[actionMethod] !== "function") {
      callback(action, false, "", `${action} is not supported`);
      return;
    }
    const text = String(msg || "");
    try {
      this._realtimeLogManager[actionMethod](text);
      callback(action, true, _jsonSafe({ msg: text }), "");
    } catch (e) {
      callback(action, false, "", _fmtErr(e));
    }
  }

  realtimeLogManagerSetFilterMsg(msg, callback) {
    return this._realtimeLogManagerFilter("setFilterMsg", msg, callback);
  }

  realtimeLogManagerAddFilterMsg(msg, callback) {
    return this._realtimeLogManagerFilter("addFilterMsg", msg, callback);
  }

  realtimeLogManagerTag(tag, callback) {
    const action = "RealtimeLogManager.tag";
    if (!this._realtimeLogManager) {
      callback(action, false, "", "No active RealtimeLogManager");
      return;
    }
    if (typeof this._realtimeLogManager.tag !== "function") {
      callback(action, false, "", `${action} is not supported`);
      return;
    }
    const text = String(tag || "");
    try {
      const taggedLogger = this._realtimeLogManager.tag(text);
      if (taggedLogger && typeof taggedLogger === "object") {
        this._realtimeLogger = taggedLogger;
      }
      callback(action, true, _jsonSafe({ tag: text }), "");
    } catch (e) {
      callback(action, false, "", _fmtErr(e));
    }
  }

  getAccountInfo() {
    if (typeof _api.getAccountInfoSync !== "function") return "{}";
    try { return _jsonSafe(_api.getAccountInfoSync() || {}); }
    catch (_) { return "{}"; }
  }

  // ── Runtime capability / system settings ───────────────────────

  canIUse(schema) {
    if (typeof _api.canIUse !== "function") return false;
    try { return !!_api.canIUse(schema || ""); }
    catch (_) { return false; }
  }

  _callSyncObject(apiName) {
    const fn = _api[apiName];
    if (typeof fn !== "function") return "{}";
    try { return _jsonSafe(fn.call(_api) || {}); }
    catch (_) { return "{}"; }
  }

  getDeviceInfo() {
    return this._callSyncObject("getDeviceInfo");
  }

  getAppBaseInfo() {
    return this._callSyncObject("getAppBaseInfo");
  }

  getSystemSetting() {
    return this._callSyncObject("getSystemSetting");
  }

  getAppAuthorizeSetting() {
    return this._callSyncObject("getAppAuthorizeSetting");
  }

  // ── Share ───────────────────────────────────────────────────────

  shareApp(title, imageUrl, query) {
    _api.shareAppMessage({ title: title || "", imageUrl: imageUrl || "", query: query || "" });
  }

  showShareMenu() {
    _api.showShareMenu({
      withShareTicket: false,
      menus: ["shareAppMessage", "shareTimeline"],
    });
  }

  hideShareMenu() {
    _api.hideShareMenu({});
  }

  onShareApp(callback) {
    _api.onShareAppMessage(() => {
      const info = callback("shareAppMessage");
      try { return typeof info === "string" ? JSON.parse(info) : (info || {}); }
      catch (_) { return {}; }
    });
  }

  // ── Rewarded Video Ad ──────────────────────────────────────────

  createRewardedAd(adId, callback) {
    try {
      if (!_api.createRewardedVideoAd) { if (callback) callback(false, "createRewardedVideoAd not supported"); return; }
      // WeChat returns a global singleton from createRewardedVideoAd. Destroying
      // it before creating again hands back the destroyed instance, and show()
      // then fails with "video-ad has been destroyed" (#12). Reuse the current
      // ad for the same unit, and only destroy an old ad the host replaced.
      if (this._rewardedAd && this._rewardedAdUnitId === adId) {
        if (callback) callback(true, "");
        return;
      }
      const ad = _api.createRewardedVideoAd({ adUnitId: adId });
      if (!ad) throw new Error("createRewardedVideoAd returned no ad");
      const previous = this._rewardedAd;
      if (previous && previous !== ad) { try { previous.destroy(); } catch (_) {} }
      if (ad !== previous) ad.onError((err) => console.warn("[SDK] RewardedAd error:", _fmtErr(err)));
      this._rewardedAd = ad;
      this._rewardedAdUnitId = adId;
      if (callback) callback(true, "");
    } catch (e) { console.warn("[SDK] createRewardedAd:", _fmtErr(e)); if (callback) callback(false, _fmtErr(e)); }
  }

  showRewardedAd(callback) {
    if (!this._rewardedAd) { callback(false, "No rewarded ad created. Call createRewardedAd first."); return; }
    try {
      const ad = this._rewardedAd;
      const onClose = (res) => {
        ad.offClose(onClose);
        callback(!!(res && res.isEnded), "");
      };
      ad.onClose(onClose);
      ad.show().catch(() => ad.load().then(() => ad.show()))
        .catch((err) => { ad.offClose(onClose); callback(false, _fmtErr(err)); });
    } catch (e) { callback(false, _fmtErr(e)); }
  }

  // ── Banner Ad ──────────────────────────────────────────────────

  createBannerAd(adId, callback) {
    try {
      if (this._bannerAd) { try { this._bannerAd.destroy(); } catch (_) {} }
      if (!_api.createBannerAd) { if (callback) callback(false, "createBannerAd not supported"); return; }
      const info = _getSystemInfoModern();
      this._bannerAd = _api.createBannerAd({
        adUnitId: adId,
        style: { left: 0, top: (info.windowHeight || info.screenHeight) - 100, width: info.windowWidth || info.screenWidth },
      });
      this._bannerAd.onError((err) => console.warn("[SDK] BannerAd error:", _fmtErr(err)));
      if (callback) callback(true, "");
    } catch (e) { console.warn("[SDK] createBannerAd:", _fmtErr(e)); if (callback) callback(false, _fmtErr(e)); }
  }

  showBannerAd() { try { if (this._bannerAd) this._bannerAd.show(); } catch (e) { console.warn("[SDK] showBannerAd:", _fmtErr(e)); } }
  hideBannerAd() { try { if (this._bannerAd) this._bannerAd.hide(); } catch (e) { console.warn("[SDK] hideBannerAd:", _fmtErr(e)); } }
  destroyBannerAd() { try { if (this._bannerAd) { this._bannerAd.destroy(); this._bannerAd = null; } } catch (e) { console.warn("[SDK] destroyBannerAd:", _fmtErr(e)); } }

  // ── Interstitial Ad ────────────────────────────────────────────

  createInterstitialAd(adId, callback) {
    try {
      if (this._interstitialAd) { try { this._interstitialAd.destroy(); } catch (_) {} }
      if (!_api.createInterstitialAd) { if (callback) callback(false, "createInterstitialAd not supported"); return; }
      this._interstitialAd = _api.createInterstitialAd({ adUnitId: adId });
      this._interstitialAd.onError((err) => console.warn("[SDK] InterstitialAd error:", _fmtErr(err)));
      if (callback) callback(true, "");
    } catch (e) { console.warn("[SDK] createInterstitialAd:", _fmtErr(e)); if (callback) callback(false, _fmtErr(e)); }
  }

  showInterstitialAd(callback) {
    if (!this._interstitialAd) { callback(false, "No interstitial ad created."); return; }
    try {
      this._interstitialAd.show()
        .then(() => callback(true, ""))
        .catch((err) => callback(false, _fmtErr(err)));
    } catch (e) { callback(false, _fmtErr(e)); }
  }

  // ── Payment ────────────────────────────────────────────────────

  requestPayment(paramsJson, callback) {
    let p;
    try { p = JSON.parse(paramsJson); } catch (_) { callback(false, "Invalid JSON params"); return; }
    const paymentMethod = PlatformRuntime.platform === "wechat"
      ? "requestMidasPayment"
      : PlatformRuntime.platform === "douyin"
        ? "requestGamePayment"
        : PlatformRuntime.platform === "tiktok"
          ? "pay"
          : "";
    const requestPayment = paymentMethod && _api[paymentMethod];
    if (typeof requestPayment !== "function") {
      callback(false, paymentMethod ? _unsupported(paymentMethod) : "Payment is not supported on this platform");
      return;
    }
    try {
      requestPayment.call(_api, {
        ...p,
        success: () => callback(true, ""),
        fail: (err) => callback(false, _fmtErr(err)),
      });
    } catch (e) {
      callback(false, _fmtErr(e));
    }
  }

  // ── TikTok Shortcut / Entrance Missions ────────────────────────

  _tiktokMissionAction(action, method, invoke, paramsJson, callback) {
    if (PlatformRuntime.platform !== "tiktok") {
      callback(action, false, false, "", `${action} is only supported on TikTok Native`);
      return;
    }
    if (typeof method !== "function") {
      callback(action, false, false, "", _unsupported(action));
      return;
    }

    // TikTok's package checker needs the concrete calls below, while runtime
    // capability still has to be checked before invoking a client-version API.
    if (typeof _api.canIUse === "function") {
      try {
        if (!_api.canIUse(action)) {
          callback(action, false, false, "", `${_platformPrefix()}.canIUse("${action}") returned false`);
          return;
        }
      } catch (e) {
        callback(action, false, false, "", `${_platformPrefix()}.canIUse("${action}") failed: ${_fmtErr(e)}`);
        return;
      }
    }

    let options = {};
    try {
      if (paramsJson) options = JSON.parse(paramsJson);
      if (!options || typeof options !== "object" || Array.isArray(options)) {
        throw new TypeError("params must be a JSON object");
      }
    } catch (e) {
      callback(action, false, false, "", `Invalid JSON params: ${_fmtErr(e)}`);
      return;
    }

    let settled = false;
    const finish = (ok, data, error) => {
      if (settled) return;
      settled = true;
      const payload = data && typeof data === "object" ? data : {};
      callback(
        action,
        !!ok,
        !!payload.canReceiveReward,
        ok ? _jsonSafe(payload) : "",
        ok ? "" : _fmtErr(error),
      );
    };

    try {
      const result = invoke({
        ...options,
        success: (res) => finish(true, res || {}, null),
        fail: (error) => finish(false, null, error),
        complete: (res) => {
          if (!settled && res && typeof res.errMsg === "string" && res.errMsg.includes(":fail")) {
            finish(false, null, res);
          }
        },
      });
      if (result && typeof result.then === "function") {
        result.then((res) => finish(true, res || {}, null)).catch((error) => finish(false, null, error));
      }
    } catch (e) {
      finish(false, null, e);
    }
  }

  addShortcut(paramsJson, callback) {
    this._tiktokMissionAction(
      "addShortcut", _api.addShortcut,
      (options) => _api.addShortcut(options), paramsJson, callback,
    );
  }

  getShortcutMissionReward(paramsJson, callback) {
    this._tiktokMissionAction(
      "getShortcutMissionReward", _api.getShortcutMissionReward,
      (options) => _api.getShortcutMissionReward(options), paramsJson, callback,
    );
  }

  startEntranceMission(paramsJson, callback) {
    this._tiktokMissionAction(
      "startEntranceMission", _api.startEntranceMission,
      (options) => _api.startEntranceMission(options), paramsJson, callback,
    );
  }

  getEntranceMissionReward(paramsJson, callback) {
    this._tiktokMissionAction(
      "getEntranceMissionReward", _api.getEntranceMissionReward,
      (options) => _api.getEntranceMissionReward(options), paramsJson, callback,
    );
  }

  // ── Vibration ──────────────────────────────────────────────────

  vibrateShort(type) { _api.vibrateShort({ type: type || "medium" }); }
  vibrateLong() { _api.vibrateLong({}); }

  // ── Keyboard ───────────────────────────────────────────────────

  showKeyboard(defaultValue, maxLength, multiple, callback) {
    _api.offKeyboardInput(); _api.offKeyboardConfirm(); _api.offKeyboardComplete();
    _api.onKeyboardInput((res) => callback("input", res.value));
    _api.onKeyboardConfirm((res) => callback("confirm", res.value));
    _api.onKeyboardComplete((res) => callback("complete", res.value));
    _api.showKeyboard({
      defaultValue: defaultValue || "",
      maxLength: maxLength || 140,
      multiple: !!multiple,
      confirmHold: false,
      confirmType: "done",
    });
  }

  hideKeyboard() {
    _api.hideKeyboard({});
    _api.offKeyboardInput(); _api.offKeyboardConfirm(); _api.offKeyboardComplete();
  }

  // ── Network / HTTP ─────────────────────────────────────────────

  httpRequest(url, method, data, headersJson, callback) {
    let h = {};
    try { h = headersJson ? JSON.parse(headersJson) : {}; } catch (_) {}
    let settled = false;
    const finish = (...args) => {
      if (settled) return;
      settled = true;
      callback(...args);
    };
    if (typeof _api.request !== "function") {
      finish(0, "", _unsupported("request"));
      return;
    }
    try {
      _api.request({
        url,
        method: method || "GET",
        data: data || "",
        header: h,
        success: (res) => {
          try {
            const body = typeof res.data === "string" ? res.data : JSON.stringify(res.data);
            finish(res.statusCode, body, "");
          } catch (err) { finish(0, "", _fmtErr(err)); }
        },
        fail: (err) => finish(0, "", _fmtErr(err)),
      });
    } catch (err) { finish(0, "", _fmtErr(err)); }
  }

  _fileTransferAction(apiName, options, callback) {
    const fn = _api[apiName];
    if (typeof fn !== "function") {
      callback(apiName, false, 0, "", _unsupported(apiName));
      return null;
    }

    let settled = false;
    const done = (...args) => {
      if (settled) return;
      settled = true;
      callback(...args);
    };

    try {
      return fn.call(_api, Object.assign({}, options || {}, {
        success: (res) => {
          const data = res || {};
          done(apiName, true, _num(data.statusCode), _jsonSafe(data), "");
        },
        fail: (err) => done(apiName, false, 0, "", _fmtErr(err)),
      }));
    } catch (e) {
      done(apiName, false, 0, "", _fmtErr(e));
      return null;
    }
  }

  downloadFile(url, filePath, headersJson, timeout, enableProfile, enableHttp2, enableQuic, callback) {
    const options = { url: url || "" };
    const headers = _jsonObject(headersJson);
    const timeoutMs = _num(timeout);
    if (filePath) options.filePath = filePath;
    if (Object.keys(headers).length > 0) options.header = headers;
    if (timeoutMs > 0) options.timeout = timeoutMs;
    options.enableProfile = enableProfile !== false;
    if (enableHttp2) options.enableHttp2 = true;
    if (enableQuic) options.enableQuic = true;
    this._fileTransferAction("downloadFile", options, callback);
  }

  uploadFile(url, filePath, name, formDataJson, headersJson, timeout, enableProfile, enableHttp2, enableQuic, callback) {
    const options = {
      url: url || "",
      filePath: filePath || "",
      name: name || "file",
    };
    const formData = _jsonObject(formDataJson);
    const headers = _jsonObject(headersJson);
    const timeoutMs = _num(timeout);
    if (Object.keys(formData).length > 0) options.formData = formData;
    if (Object.keys(headers).length > 0) options.header = headers;
    if (timeoutMs > 0) options.timeout = timeoutMs;
    options.enableProfile = enableProfile !== false;
    if (enableHttp2) options.enableHttp2 = true;
    if (enableQuic) options.enableQuic = true;
    this._fileTransferAction("uploadFile", options, callback);
  }

  _disposeSocket(state) {
    if (!state || !state.task) return;
    for (const [event, listener] of Object.entries(state.listeners)) {
      const off = state.task[`off${event}`];
      if (typeof off === "function") {
        try { off.call(state.task, listener); } catch (_) {}
      }
    }
    if (!state.closed && typeof state.task.close === "function") {
      state.closed = true;
      try { state.task.close({ success() {}, fail() {} }); } catch (_) {}
    }
  }

  connectSocket(url, headersJson, protocolsJson, tcpNoDelay, perMessageDeflate, timeout, forceCellularNetwork, callback, eventCallback) {
    if (typeof _api.connectSocket !== "function") {
      callback("connectSocket", false, "", _unsupported("connectSocket"));
      return false;
    }

    const options = { url: url || "" };
    const headers = _jsonObject(headersJson);
    const protocols = _jsonArray(protocolsJson);
    const timeoutMs = _num(timeout);
    if (Object.keys(headers).length > 0) options.header = headers;
    if (protocols.length > 0) options.protocols = protocols.map((item) => String(item));
    if (tcpNoDelay) options.tcpNoDelay = true;
    if (perMessageDeflate) options.perMessageDeflate = true;
    if (timeoutMs > 0) options.timeout = timeoutMs;
    if (forceCellularNetwork) options.forceCellularNetwork = true;

    const state = { task: null, listeners: {}, registered: false, closed: false,
      failed: false, accepted: false, opened: false, settled: false };
    state.finish = (ok, res) => {
      if (state.settled) return;
      state.settled = true;
      callback("connectSocket", ok, ok ? _jsonSafe(res || {}) : "", ok ? "" : _fmtErr(res));
    };
    const fail = (err) => {
      state.failed = true;
      if (this._pendingSocket === state) this._pendingSocket = null;
      if (this._socketState === state) {
        this._socketState = null;
        this._socketTask = null;
      }
      this._disposeSocket(state);
      state.finish(false, err);
    };
    const activate = () => {
      if (!state.registered || state.failed || state.closed || this._pendingSocket !== state) return;
      const previous = this._socketState;
      this._socketState = state;
      this._socketTask = state.task;
      this._pendingSocket = null;
      if (previous !== state) this._disposeSocket(previous);
    };
    const pending = this._pendingSocket;
    this._pendingSocket = state;
    if (pending && pending !== this._socketState) {
      pending.failed = true;
      this._disposeSocket(pending);
      pending.finish(false, "WebSocket connection attempt superseded");
    }

    try {
      state.task = _api.connectSocket(Object.assign({}, options, {
        success: (res) => {
          state.accepted = true;
          state.response = res;
          if (state.registered && !state.failed) {
            if (typeof state.task.onOpen !== "function") activate();
            state.finish(true, res);
          }
        },
        fail,
      }));
      if (state.failed) { this._disposeSocket(state); return false; }
      if (!state.task) { fail("connectSocket returned no SocketTask"); return false; }
      const listeners = {
        Open: (res) => {
          if (state.closing) return;
          state.opened = true;
          state.openResponse = res;
          activate();
          if (this._socketState === state && state.registered) eventCallback("open", "", _jsonSafe(res || {}), "");
        },
        Message: (res) => {
          if (this._socketState !== state) return;
          const payload = _socketMessagePayload(res && res.data);
          eventCallback("message", payload.data, payload.dataJson, "");
        },
        Error: (err) => {
          if (this._socketState === state) eventCallback("error", "", _jsonSafe(err || {}), _fmtErr(err));
          else if (this._pendingSocket === state) fail(err);
        },
        Close: (res) => {
          state.closed = true;
          if (this._socketState !== state) {
            if (this._pendingSocket === state) fail("WebSocket closed before opening");
            return;
          }
          this._socketState = null;
          this._socketTask = null;
          if (this._pendingSocket === state) this._pendingSocket = null;
          eventCallback("close", "", _jsonSafe(res || {}), "");
        },
      };
      for (const [event, listener] of Object.entries(listeners)) {
        if (typeof state.task[`on${event}`] === "function") {
          state.listeners[event] = listener;
          state.task[`on${event}`](listener);
        }
      }
      state.registered = true;
      if (state.failed || state.closed) { this._disposeSocket(state); return false; }
      // Keep a working connection while its replacement is still opening.
      if (!this._socketState) {
        this._socketState = state;
        this._socketTask = state.task;
      }
      if (state.opened || (state.accepted && typeof state.task.onOpen !== "function")) activate();
      if (state.accepted) state.finish(true, state.response);
      if (state.opened && this._socketState === state) eventCallback("open", "", _jsonSafe(state.openResponse || {}), "");
      return true;
    } catch (e) {
      fail(e);
      return false;
    }
  }

  sendSocketMessage(data, callback) {
    const task = this._socketTask;
    if (!task) {
      callback("sendSocketMessage", false, "", "No active WebSocket connection");
      return;
    }
    if (typeof task.send !== "function") {
      callback("sendSocketMessage", false, "", _unsupported("SocketTask.send"));
      return;
    }
    try {
      task.send({
        data: data || "",
        success: (res) => callback("sendSocketMessage", true, _jsonSafe(res || {}), ""),
        fail: (err) => callback("sendSocketMessage", false, "", _fmtErr(err)),
      });
    } catch (e) {
      callback("sendSocketMessage", false, "", _fmtErr(e));
    }
  }

  closeSocket(code, reason, callback) {
    const task = this._socketTask;
    const state = this._socketState;
    const pending = this._pendingSocket;
    if (pending) {
      this._pendingSocket = null;
      pending.failed = true;
      if (pending !== state) this._disposeSocket(pending);
      pending.finish(false, "WebSocket connection attempt canceled");
    }
    if (!task) {
      callback("closeSocket", !!pending, pending ? "{}" : "", pending ? "" : "No active WebSocket connection");
      return;
    }
    if (typeof task.close !== "function") {
      callback("closeSocket", false, "", _unsupported("SocketTask.close"));
      return;
    }
    const options = {};
    const closeCode = _num(code);
    if (closeCode > 0) options.code = closeCode;
    if (reason) options.reason = reason;
    if (state) state.closing = true;
    try {
      task.close(Object.assign({}, options, {
        success: (res) => callback("closeSocket", true, _jsonSafe(res || {}), ""),
        fail: (err) => {
          if (state) state.closing = false;
          callback("closeSocket", false, "", _fmtErr(err));
        },
      }));
    } catch (e) {
      if (state) state.closing = false;
      callback("closeSocket", false, "", _fmtErr(e));
    }
  }

  fileSystemCall(method, optionsJson, callback) {
    if (_isBlockedTikTokPublicFileSystem("fileSystemCall")) {
      callback(method || "", false, "", TIKTOK_PUBLIC_FILE_SYSTEM_ERROR);
      return;
    }
    if (typeof _api.getFileSystemManager !== "function") {
      callback(method || "", false, "", _unsupported("getFileSystemManager"));
      return;
    }
    let fs = null;
    try {
      fs = _api.getFileSystemManager();
    } catch (e) {
      callback(method || "", false, "", _fmtErr(e));
      return;
    }

    const apiName = method || "";
    const fn = fs && fs[apiName];
    if (typeof fn !== "function") {
      callback(apiName, false, "", `FileSystemManager.${apiName} is not supported`);
      return;
    }

    const options = _jsonObject(optionsJson);
    try {
      fn.call(fs, Object.assign({}, options, {
        success: (res) => callback(apiName, true, _jsonSafe(_normalizeFileSystemResult(res || {})), ""),
        fail: (err) => callback(apiName, false, "", _fmtErr(err)),
      }));
    } catch (e) {
      callback(apiName, false, "", _fmtErr(e));
    }
  }

  _subpackageAction(apiName, options, callback, progressCallback) {
    const fn = _api[apiName];
    if (typeof fn !== "function") {
      callback(apiName, false, "", _unsupported(apiName));
      return null;
    }
    try {
      const task = fn.call(_api, Object.assign({}, options || {}, {
        success: (res) => callback(apiName, true, _jsonSafe(res || {}), ""),
        fail: (err) => callback(apiName, false, "", _fmtErr(err)),
      }));
      if (task && typeof task.onProgressUpdate === "function" && progressCallback) {
        task.onProgressUpdate((res) => {
          const data = res || {};
          progressCallback(
            apiName,
            _num(data.progress),
            _num(data.totalBytesWritten),
            _num(data.totalBytesExpectedToWrite),
            _jsonSafe(data));
        });
      }
      return task || null;
    } catch (e) {
      callback(apiName, false, "", _fmtErr(e));
      return null;
    }
  }

  loadSubpackage(name, callback, progressCallback) {
    this._subpackageAction("loadSubpackage", { name: name || "" }, callback, progressCallback);
  }

  preDownloadSubpackage(name, packageType, callback, progressCallback) {
    const options = { packageType: packageType || "normal" };
    if (name) options.name = name;
    this._subpackageAction("preDownloadSubpackage", options, callback, progressCallback);
  }

  createWorker(scriptPath, useExperimentalWorker, callback, eventCallback) {
    if (typeof _api.createWorker !== "function") {
      callback("createWorker", false, "", _unsupported("createWorker"));
      return false;
    }
    try {
      if (this._worker && typeof this._worker.terminate === "function") {
        try { this._worker.terminate(); } catch (_) {}
      }
      const options = {};
      if (useExperimentalWorker) options.useExperimentalWorker = true;
      const worker = _api.createWorker(scriptPath || "", options);
      this._worker = worker || null;
      if (!this._worker) {
        callback("createWorker", false, "", `${_platformPrefix()}.createWorker returned no Worker`);
        return false;
      }
      if (typeof this._worker.onMessage === "function") {
        this._worker.onMessage((res) => eventCallback("message", _jsonSafe((res && res.message) || {}), ""));
      }
      if (typeof this._worker.onError === "function") {
        this._worker.onError((res) => eventCallback("error", _jsonSafe(res || {}), _fmtErr((res && res.error) || res)));
      }
      if (typeof this._worker.onProcessKilled === "function") {
        this._worker.onProcessKilled((res) => eventCallback("processKilled", _jsonSafe(res || {}), ""));
      }
      callback("createWorker", true, _jsonSafe({
        scriptPath: scriptPath || "",
        useExperimentalWorker: !!useExperimentalWorker,
        env: this._worker.env || {},
      }), "");
      return true;
    } catch (e) {
      this._worker = null;
      callback("createWorker", false, "", _fmtErr(e));
      return false;
    }
  }

  workerPostMessage(messageJson, callback) {
    if (!this._worker) {
      callback("Worker.postMessage", false, "", "No active Worker");
      return false;
    }
    if (typeof this._worker.postMessage !== "function") {
      callback("Worker.postMessage", false, "", "Worker.postMessage is not supported");
      return false;
    }
    const message = _jsonObject(messageJson);
    try {
      this._worker.postMessage(message);
      callback("Worker.postMessage", true, _jsonSafe({ message }), "");
      return true;
    } catch (e) {
      callback("Worker.postMessage", false, "", _fmtErr(e));
      return false;
    }
  }

  workerTerminate(callback) {
    if (!this._worker) {
      callback("Worker.terminate", false, "", "No active Worker");
      return false;
    }
    if (typeof this._worker.terminate !== "function") {
      callback("Worker.terminate", false, "", "Worker.terminate is not supported");
      return false;
    }
    try {
      this._worker.terminate();
      this._worker = null;
      callback("Worker.terminate", true, "{}", "");
      return true;
    } catch (e) {
      callback("Worker.terminate", false, "", _fmtErr(e));
      return false;
    }
  }

  // ── Media / Images ─────────────────────────────────────────────

  _mediaAction(apiName, options, callback) {
    const fn = _api[apiName];
    if (typeof fn !== "function") {
      callback(apiName, false, "", _unsupported(apiName));
      return false;
    }
    try {
      fn.call(_api, Object.assign({}, options || {}, {
        success: (res) => callback(apiName, true, _jsonSafe(res || {}), ""),
        fail: (err) => callback(apiName, false, "", _fmtErr(err)),
      }));
      return true;
    } catch (e) {
      callback(apiName, false, "", _fmtErr(e));
      return false;
    }
  }

  chooseMedia(count, mediaTypeJson, sourceTypeJson, maxDuration, sizeTypeJson, camera, callback) {
    return this._mediaAction("chooseMedia", {
      count: Math.max(1, Math.floor(_num(count) || 9)),
      mediaType: _jsonArray(mediaTypeJson, ["image", "video"]),
      sourceType: _jsonArray(sourceTypeJson, ["album", "camera"]),
      maxDuration: Math.max(3, Math.floor(_num(maxDuration) || 10)),
      sizeType: _jsonArray(sizeTypeJson, ["original", "compressed"]),
      camera: camera || "back",
    }, callback);
  }

  chooseImage(count, sizeTypeJson, sourceTypeJson, callback) {
    return this._mediaAction("chooseImage", {
      count: Math.max(1, Math.floor(_num(count) || 9)),
      sizeType: _jsonArray(sizeTypeJson, ["original", "compressed"]),
      sourceType: _jsonArray(sourceTypeJson, ["album", "camera"]),
    }, callback);
  }

  previewImage(urlsJson, current, showmenu, referrerPolicy, callback) {
    return this._mediaAction("previewImage", {
      urls: _jsonArray(urlsJson),
      current: current || "",
      showmenu: showmenu !== false,
      referrerPolicy: referrerPolicy || "no-referrer",
    }, callback);
  }

  saveImageToPhotosAlbum(filePath, callback) {
    return this._mediaAction("saveImageToPhotosAlbum", {
      filePath: filePath || "",
    }, callback);
  }

  compressImage(src, quality, compressedWidth, compressedHeight, callback) {
    const options = {
      src: src || "",
      quality: Math.max(0, Math.min(100, Math.floor(_num(quality) || 80))),
    };
    if (_num(compressedWidth) > 0) options.compressedWidth = Math.floor(_num(compressedWidth));
    if (_num(compressedHeight) > 0) options.compressedHeight = Math.floor(_num(compressedHeight));
    return this._mediaAction("compressImage", options, callback);
  }

  // ── Camera ─────────────────────────────────────────────────────

  _cameraInfo() {
    if (!this._camera) return {};
    return {
      x: _num(this._camera.x),
      y: _num(this._camera.y),
      width: _num(this._camera.width),
      height: _num(this._camera.height),
      devicePosition: this._camera.devicePosition || "",
      flash: this._camera.flash || "",
      size: this._camera.size || "",
    };
  }

  _cameraAction(action, methodName, args, callback) {
    if (!this._camera) {
      callback(action, false, "", "No active Camera");
      return false;
    }
    const fn = this._camera[methodName];
    if (typeof fn !== "function") {
      callback(action, false, "", `${action} is not supported`);
      return false;
    }
    try {
      const result = fn.apply(this._camera, args || []);
      if (result && typeof result.then === "function") {
        return result
          .then((res) => {
            callback(action, true, _jsonSafe(res || {}), "");
            return res;
          })
          .catch((err) => {
            callback(action, false, "", _fmtErr(err));
            return null;
          });
      }
      callback(action, true, "{}", "");
      return result === undefined ? true : result;
    } catch (e) {
      callback(action, false, "", _fmtErr(e));
      return false;
    }
  }

  createCamera(x, y, width, height, devicePosition, flash, size, callback, eventCallback) {
    if (typeof _api.createCamera !== "function") {
      callback("createCamera", false, "", _unsupported("createCamera"));
      return false;
    }
    try {
      if (this._camera && typeof this._camera.destroy === "function") {
        try { this._camera.destroy(); } catch (_) {}
      }
      let pendingSuccess = null;
      let pendingFailure = null;
      let settled = false;
      const finish = (ok, data, err) => {
        if (settled) return;
        settled = true;
        if (ok) {
          callback("createCamera", true, _jsonSafe(Object.assign({}, data || {}, { camera: this._cameraInfo() })), "");
        } else {
          callback("createCamera", false, "", _fmtErr(err));
        }
      };
      const camera = _api.createCamera({
        x: _num(x),
        y: _num(y),
        width: _num(width) || 300,
        height: _num(height) || 150,
        devicePosition: devicePosition || "back",
        flash: flash || "auto",
        size: size || "small",
        success: (res) => {
          if (this._camera) finish(true, res || {}, null);
          else pendingSuccess = res || {};
        },
        fail: (err) => {
          if (this._camera) finish(false, null, err);
          else pendingFailure = err;
        },
      });
      this._camera = camera || null;
      if (!this._camera) {
        finish(false, null, `${_platformPrefix()}.createCamera returned no Camera`);
        return false;
      }
      if (typeof this._camera.onAuthCancel === "function") {
        this._camera.onAuthCancel(() => eventCallback("authCancel", "{}", ""));
      }
      if (typeof this._camera.onStop === "function") {
        this._camera.onStop((res) => eventCallback("stop", _jsonSafe(res || {}), ""));
      }
      if (typeof this._camera.onCameraFrame === "function") {
        this._camera.onCameraFrame((res) => eventCallback("frame", _jsonSafe(_normalizeCameraFrame(res || {})), ""));
      }
      if (pendingFailure) finish(false, null, pendingFailure);
      else if (pendingSuccess) finish(true, pendingSuccess, null);
      return true;
    } catch (e) {
      this._camera = null;
      callback("createCamera", false, "", _fmtErr(e));
      return false;
    }
  }

  cameraTakePhoto(quality, callback) {
    return this._cameraAction("Camera.takePhoto", "takePhoto", [quality || "normal"], callback);
  }

  cameraStartRecord(callback) {
    return this._cameraAction("Camera.startRecord", "startRecord", [], callback);
  }

  cameraStopRecord(compressed, callback) {
    return this._cameraAction("Camera.stopRecord", "stopRecord", [!!compressed], callback);
  }

  cameraSetZoom(zoom, callback) {
    return this._cameraAction("Camera.setZoom", "setZoom", [{ zoom: _num(zoom) }], callback);
  }

  cameraListenFrameChange(useActiveWorker, callback) {
    const args = (useActiveWorker && this._worker) ? [this._worker] : [];
    return this._cameraAction("Camera.listenFrameChange", "listenFrameChange", args, callback);
  }

  cameraCloseFrameChange(callback) {
    return this._cameraAction("Camera.closeFrameChange", "closeFrameChange", [], callback);
  }

  cameraDestroy(callback) {
    if (!this._camera) {
      callback("Camera.destroy", false, "", "No active Camera");
      return false;
    }
    const camera = this._camera;
    if (typeof camera.destroy !== "function") {
      callback("Camera.destroy", false, "", "Camera.destroy is not supported");
      return false;
    }
    try {
      camera.destroy();
      this._camera = null;
      callback("Camera.destroy", true, "{}", "");
      return true;
    } catch (e) {
      callback("Camera.destroy", false, "", _fmtErr(e));
      return false;
    }
  }

  // ── Video ──────────────────────────────────────────────────────

  _videoEventDefs() {
    return [
      ["waiting", "onWaiting", "offWaiting"],
      ["progress", "onProgress", "offProgress"],
      ["play", "onPlay", "offPlay"],
      ["pause", "onPause", "offPause"],
      ["ended", "onEnded", "offEnded"],
      ["timeUpdate", "onTimeUpdate", "offTimeUpdate"],
      ["error", "onError", "offError"],
    ];
  }

  _videoEvents(eventsJson) {
    const all = this._videoEventDefs().map(([event]) => event);
    const requested = _jsonArray(eventsJson, all).map((event) => String(event));
    return requested.length ? requested : all;
  }

  _videoState() {
    const video = this._video;
    if (!video) return {};
    return {
      x: video.x !== undefined ? _num(video.x) : 0,
      y: video.y !== undefined ? _num(video.y) : 0,
      width: video.width !== undefined ? _num(video.width) : 300,
      height: video.height !== undefined ? _num(video.height) : 150,
      src: video.src || "",
      poster: video.poster || "",
      initialTime: video.initialTime !== undefined ? _num(video.initialTime) : 0,
      playbackRate: video.playbackRate !== undefined ? _num(video.playbackRate) : 1,
      live: !!video.live,
      objectFit: video.objectFit || "contain",
      controls: video.controls !== undefined ? !!video.controls : true,
      showProgress: video.showProgress !== undefined ? !!video.showProgress : true,
      showProgressInControlMode: video.showProgressInControlMode !== undefined ? !!video.showProgressInControlMode : true,
      backgroundColor: video.backgroundColor || "#000000",
      autoplay: !!video.autoplay,
      loop: !!video.loop,
      muted: !!video.muted,
      obeyMuteSwitch: !!video.obeyMuteSwitch,
      enableProgressGesture: video.enableProgressGesture !== undefined ? !!video.enableProgressGesture : true,
      enablePlayGesture: !!video.enablePlayGesture,
      showCenterPlayBtn: video.showCenterPlayBtn !== undefined ? !!video.showCenterPlayBtn : true,
      underGameView: !!video.underGameView,
      autoPauseIfNavigate: video.autoPauseIfNavigate !== undefined ? !!video.autoPauseIfNavigate : true,
      autoPauseIfOpenNative: video.autoPauseIfOpenNative !== undefined ? !!video.autoPauseIfOpenNative : true,
    };
  }

  _applyVideoProperties(properties) {
    if (!this._video) return;
    [
      "x",
      "y",
      "width",
      "height",
      "src",
      "poster",
      "initialTime",
      "playbackRate",
      "live",
      "objectFit",
      "controls",
      "showProgress",
      "showProgressInControlMode",
      "backgroundColor",
      "autoplay",
      "loop",
      "muted",
      "obeyMuteSwitch",
      "enableProgressGesture",
      "enablePlayGesture",
      "showCenterPlayBtn",
      "underGameView",
      "autoPauseIfNavigate",
      "autoPauseIfOpenNative",
    ].forEach((key) => {
      if (Object.prototype.hasOwnProperty.call(properties, key)) {
        this._video[key] = properties[key];
      }
    });
  }

  _offVideoListeners(events) {
    if (!this._video || !this._videoListeners) return [];
    const wanted = events && events.length ? events : this._videoEventDefs().map(([event]) => event);
    const removed = [];
    this._videoEventDefs().forEach(([event, _onName, offName]) => {
      if (!wanted.includes(event)) return;
      const listener = this._videoListeners[event];
      const off = this._video[offName];
      if (listener && typeof off === "function") {
        off.call(this._video, listener);
        removed.push(event);
      }
      delete this._videoListeners[event];
    });
    return removed;
  }

  createVideo(optionsJson, callback, eventCallback) {
    if (typeof _api.createVideo !== "function") {
      callback("createVideo", false, "", _unsupported("createVideo"));
      return false;
    }
    try {
      if (this._video) {
        try { this._offVideoListeners(); } catch (_) {}
        if (typeof this._video.destroy === "function") {
          try { this._video.destroy(); } catch (_) {}
        }
      }
      this._video = _api.createVideo(_jsonObject(optionsJson)) || null;
      this._videoListeners = {};
      if (!this._video) {
        callback("createVideo", false, "", `${_platformPrefix()}.createVideo returned no Video`);
        return false;
      }
      if (typeof eventCallback === "function") {
        this._videoEventDefs().forEach(([event, onName]) => {
          const on = this._video[onName];
          if (typeof on !== "function") return;
          const listener = (res) => {
            eventCallback(event, _jsonSafe(res || {}), event === "error" ? _fmtErr(res) : "");
          };
          this._videoListeners[event] = listener;
          on.call(this._video, listener);
        });
      }
      callback("createVideo", true, _jsonSafe(this._videoState()), "");
      return true;
    } catch (e) {
      this._video = null;
      this._videoListeners = {};
      callback("createVideo", false, "", _fmtErr(e));
      return false;
    }
  }

  setVideoProperties(propertiesJson, callback) {
    if (!this._video) {
      callback("Video.setProperties", false, "", "No active Video");
      return false;
    }
    try {
      this._applyVideoProperties(_jsonObject(propertiesJson));
      callback("Video.setProperties", true, _jsonSafe(this._videoState()), "");
      return true;
    } catch (e) {
      callback("Video.setProperties", false, "", _fmtErr(e));
      return false;
    }
  }

  getVideoState(callback) {
    if (!this._video) {
      callback("Video.getState", false, "", "No active Video");
      return false;
    }
    callback("Video.getState", true, _jsonSafe(this._videoState()), "");
    return true;
  }

  _videoAction(action, methodName, args, callback) {
    if (!this._video) {
      callback(action, false, "", "No active Video");
      return false;
    }
    const fn = this._video[methodName];
    if (typeof fn !== "function") {
      callback(action, false, "", `${action} is not supported`);
      return false;
    }
    let settled = false;
    const finish = (ok, err) => {
      if (settled) return;
      settled = true;
      callback(action, !!ok, ok ? _jsonSafe(this._videoState()) : "", ok ? "" : _fmtErr(err));
    };
    try {
      const result = fn.apply(this._video, args || []);
      if (result && typeof result.then === "function") {
        return result
          .then((res) => {
            finish(true);
            return res;
          })
          .catch((err) => {
            finish(false, err);
            return null;
          });
      }
      finish(true);
      return result === undefined ? true : result;
    } catch (e) {
      finish(false, e);
      return false;
    }
  }

  videoPlay(callback) {
    return this._videoAction("Video.play", "play", [], callback);
  }

  videoPause(callback) {
    return this._videoAction("Video.pause", "pause", [], callback);
  }

  videoStop(callback) {
    return this._videoAction("Video.stop", "stop", [], callback);
  }

  videoSeek(time, callback) {
    return this._videoAction("Video.seek", "seek", [_num(time)], callback);
  }

  videoRequestFullScreen(direction, callback) {
    return this._videoAction("Video.requestFullScreen", "requestFullScreen", [_num(direction)], callback);
  }

  videoExitFullScreen(callback) {
    return this._videoAction("Video.exitFullScreen", "exitFullScreen", [], callback);
  }

  stopVideoListener(eventsJson, callback) {
    if (!this._video) {
      callback("Video.off", false, "", "No active Video");
      return false;
    }
    try {
      const events = this._videoEvents(eventsJson);
      this._offVideoListeners(events);
      callback("Video.off", true, _jsonSafe({ events }), "");
      return true;
    } catch (e) {
      callback("Video.off", false, "", _fmtErr(e));
      return false;
    }
  }

  videoDestroy(callback) {
    if (!this._video) {
      callback("Video.destroy", false, "", "No active Video");
      return false;
    }
    try {
      this._offVideoListeners();
      if (typeof this._video.destroy === "function") {
        this._video.destroy();
      }
      this._video = null;
      this._videoListeners = {};
      callback("Video.destroy", true, "{}", "");
      return true;
    } catch (e) {
      callback("Video.destroy", false, "", _fmtErr(e));
      return false;
    }
  }

  // ── Recorder Manager ───────────────────────────────────────────

  _recorderEventDefs() {
    return [
      ["start", "onStart"],
      ["resume", "onResume"],
      ["pause", "onPause"],
      ["stop", "onStop"],
      ["frameRecorded", "onFrameRecorded"],
      ["error", "onError"],
      ["interruptionBegin", "onInterruptionBegin"],
      ["interruptionEnd", "onInterruptionEnd"],
    ];
  }

  _registerRecorderManagerListeners() {
    if (!this._recorderManager || this._recorderManagerListenersBoundTo === this._recorderManager) {
      return;
    }
    this._recorderEventDefs().forEach(([eventName, onName]) => {
      const on = this._recorderManager[onName];
      if (typeof on !== "function") return;
      on.call(this._recorderManager, (res) => {
        if (typeof this._recorderEventCallback !== "function") return;
        const data = _normalizeRecorderEvent(eventName, res || {});
        this._recorderEventCallback(
          eventName,
          _jsonSafe(data),
          eventName === "error" ? _fmtErr(data) : "");
      });
    });
    this._recorderManagerListenersBoundTo = this._recorderManager;
  }

  getRecorderManager(callback, eventCallback) {
    if (typeof _api.getRecorderManager !== "function") {
      callback("getRecorderManager", false, "", _unsupported("getRecorderManager"));
      return false;
    }
    try {
      this._recorderManager = _api.getRecorderManager() || null;
      this._recorderEventCallback = eventCallback;
      if (!this._recorderManager) {
        callback("getRecorderManager", false, "", `${_platformPrefix()}.getRecorderManager returned no RecorderManager`);
        return false;
      }
      this._registerRecorderManagerListeners();
      callback("getRecorderManager", true, "{}", "");
      return true;
    } catch (e) {
      this._recorderManager = null;
      this._recorderEventCallback = null;
      this._recorderManagerListenersBoundTo = null;
      callback("getRecorderManager", false, "", _fmtErr(e));
      return false;
    }
  }

  _recorderManagerAction(action, methodName, args, callback) {
    if (!this._recorderManager) {
      callback(action, false, "", "No active RecorderManager");
      return false;
    }
    const fn = this._recorderManager[methodName];
    if (typeof fn !== "function") {
      callback(action, false, "", `${action} is not supported`);
      return false;
    }
    try {
      const result = fn.apply(this._recorderManager, args || []);
      if (result && typeof result.then === "function") {
        return result
          .then((res) => {
            callback(action, true, _jsonSafe(res || {}), "");
            return res;
          })
          .catch((err) => {
            callback(action, false, "", _fmtErr(err));
            return null;
          });
      }
      callback(action, true, "{}", "");
      return result === undefined ? true : result;
    } catch (e) {
      callback(action, false, "", _fmtErr(e));
      return false;
    }
  }

  recorderStart(optionsJson, callback) {
    return this._recorderManagerAction("RecorderManager.start", "start", [_jsonObject(optionsJson)], callback);
  }

  recorderPause(callback) {
    return this._recorderManagerAction("RecorderManager.pause", "pause", [], callback);
  }

  recorderResume(callback) {
    return this._recorderManagerAction("RecorderManager.resume", "resume", [], callback);
  }

  recorderStop(callback) {
    return this._recorderManagerAction("RecorderManager.stop", "stop", [], callback);
  }

  // ── Audio sources / VideoDecoder / MediaAudioPlayer ─────────────

  getAvailableAudioSources(callback) {
    if (typeof _api.getAvailableAudioSources !== "function") {
      callback("[]", "", _unsupported("getAvailableAudioSources"));
      return false;
    }
    try {
      const result = _api.getAvailableAudioSources({
        success: (res) => {
          const data = res || {};
          callback(_jsonSafe(Array.isArray(data.audioSources) ? data.audioSources : []), _jsonSafe(data), "");
        },
        fail: (err) => callback("[]", "", _fmtErr(err)),
      });
      if (result && typeof result.then === "function") {
        return result
          .then((res) => {
            const data = res || {};
            callback(_jsonSafe(Array.isArray(data.audioSources) ? data.audioSources : []), _jsonSafe(data), "");
            return res;
          })
          .catch((err) => {
            callback("[]", "", _fmtErr(err));
            return null;
          });
      }
      return true;
    } catch (e) {
      callback("[]", "", _fmtErr(e));
      return false;
    }
  }

  _videoDecoderEvents(eventsJson) {
    const events = _jsonArray(eventsJson);
    return events.length ? events.map((eventName) => String(eventName)) : ["start", "stop", "seek", "bufferchange", "ended"];
  }

  createVideoDecoder(callback) {
    if (typeof _api.createVideoDecoder !== "function") {
      callback("createVideoDecoder", false, "", _unsupported("createVideoDecoder"));
      return false;
    }
    try {
      if (this._videoDecoder && typeof this._videoDecoder.remove === "function") {
        try { this._videoDecoder.remove(); } catch (_) {}
      }
      this._videoDecoder = _api.createVideoDecoder() || null;
      this._videoDecoderListeners = {};
      if (!this._videoDecoder) {
        callback("createVideoDecoder", false, "", `${_platformPrefix()}.createVideoDecoder returned no VideoDecoder`);
        return false;
      }
      callback("createVideoDecoder", true, "{}", "");
      return true;
    } catch (e) {
      this._videoDecoder = null;
      this._videoDecoderListeners = {};
      callback("createVideoDecoder", false, "", _fmtErr(e));
      return false;
    }
  }

  _videoDecoderAction(action, methodName, args, callback, clearOnSuccess = false) {
    if (!this._videoDecoder) {
      callback(action, false, "", "No active VideoDecoder");
      return false;
    }
    const fn = this._videoDecoder[methodName];
    if (typeof fn !== "function") {
      callback(action, false, "", `${action} is not supported`);
      return false;
    }
    let settled = false;
    const finish = (ok, data, err) => {
      if (settled) return;
      settled = true;
      callback(action, !!ok, ok ? _jsonSafe(data || {}) : "", ok ? "" : _fmtErr(err));
      if (ok && clearOnSuccess) {
        this._videoDecoder = null;
        this._videoDecoderListeners = {};
      }
    };
    try {
      const result = fn.apply(this._videoDecoder, args || []);
      if (result && typeof result.then === "function") {
        return result
          .then((res) => {
            finish(true, res || {});
            return res;
          })
          .catch((err) => {
            finish(false, null, err);
            return null;
          });
      }
      finish(true, result || {});
      return result === undefined ? true : result;
    } catch (e) {
      finish(false, null, e);
      return false;
    }
  }

  videoDecoderStart(optionsJson, callback) {
    return this._videoDecoderAction("VideoDecoder.start", "start", [_jsonObject(optionsJson)], callback);
  }

  videoDecoderSeek(position, callback) {
    return this._videoDecoderAction("VideoDecoder.seek", "seek", [_num(position)], callback);
  }

  videoDecoderStop(callback) {
    return this._videoDecoderAction("VideoDecoder.stop", "stop", [], callback);
  }

  videoDecoderRemove(callback) {
    return this._videoDecoderAction("VideoDecoder.remove", "remove", [], callback, true);
  }

  videoDecoderGetFrameData(callback) {
    if (!this._videoDecoder) {
      callback("VideoDecoder.getFrameData", false, "", "No active VideoDecoder");
      return false;
    }
    if (typeof this._videoDecoder.getFrameData !== "function") {
      callback("VideoDecoder.getFrameData", false, "", "VideoDecoder.getFrameData is not supported");
      return false;
    }
    try {
      callback("VideoDecoder.getFrameData", true, _jsonSafe(_normalizeVideoDecoderFrame(this._videoDecoder.getFrameData())), "");
      return true;
    } catch (e) {
      callback("VideoDecoder.getFrameData", false, "", _fmtErr(e));
      return false;
    }
  }

  startVideoDecoderListener(eventsJson, callback, eventCallback) {
    if (!this._videoDecoder) {
      callback("VideoDecoder.on", false, "", "No active VideoDecoder");
      return false;
    }
    if (typeof this._videoDecoder.on !== "function") {
      callback("VideoDecoder.on", false, "", "VideoDecoder.on is not supported");
      return false;
    }
    this._videoDecoderListeners = this._videoDecoderListeners || {};
    const events = this._videoDecoderEvents(eventsJson);
    try {
      for (const eventName of events) {
        if (this._videoDecoderListeners[eventName] && typeof this._videoDecoder.off === "function") {
          try { this._videoDecoder.off(eventName, this._videoDecoderListeners[eventName]); } catch (_) {}
        }
        const listener = (res) => eventCallback(eventName, _jsonSafe(res || {}), "");
        this._videoDecoderListeners[eventName] = listener;
        this._videoDecoder.on(eventName, listener);
      }
      callback("VideoDecoder.on", true, _jsonSafe({ events }), "");
      return true;
    } catch (e) {
      callback("VideoDecoder.on", false, "", _fmtErr(e));
      return false;
    }
  }

  stopVideoDecoderListener(eventsJson, callback) {
    if (!this._videoDecoder) {
      callback("VideoDecoder.off", false, "", "No active VideoDecoder");
      return false;
    }
    if (typeof this._videoDecoder.off !== "function") {
      callback("VideoDecoder.off", false, "", "VideoDecoder.off is not supported");
      return false;
    }
    this._videoDecoderListeners = this._videoDecoderListeners || {};
    const events = this._videoDecoderEvents(eventsJson);
    try {
      for (const eventName of events) {
        const listener = this._videoDecoderListeners[eventName];
        if (listener) {
          this._videoDecoder.off(eventName, listener);
          delete this._videoDecoderListeners[eventName];
        }
      }
      callback("VideoDecoder.off", true, _jsonSafe({ events }), "");
      return true;
    } catch (e) {
      callback("VideoDecoder.off", false, "", _fmtErr(e));
      return false;
    }
  }

  _mediaAudioState() {
    if (!this._mediaAudioPlayer) return {};
    return {
      volume: this._mediaAudioPlayer.volume !== undefined ? _num(this._mediaAudioPlayer.volume) : 1,
    };
  }

  createMediaAudioPlayer(volume, callback) {
    if (typeof _api.createMediaAudioPlayer !== "function") {
      callback("createMediaAudioPlayer", false, "", _unsupported("createMediaAudioPlayer"));
      return false;
    }
    try {
      if (this._mediaAudioPlayer && typeof this._mediaAudioPlayer.destroy === "function") {
        try { this._mediaAudioPlayer.destroy(); } catch (_) {}
      }
      this._mediaAudioPlayer = _api.createMediaAudioPlayer() || null;
      if (!this._mediaAudioPlayer) {
        callback("createMediaAudioPlayer", false, "", `${_platformPrefix()}.createMediaAudioPlayer returned no MediaAudioPlayer`);
        return false;
      }
      this._mediaAudioPlayer.volume = Math.max(0, Math.min(1, _num(volume)));
      callback("createMediaAudioPlayer", true, _jsonSafe(this._mediaAudioState()), "");
      return true;
    } catch (e) {
      this._mediaAudioPlayer = null;
      callback("createMediaAudioPlayer", false, "", _fmtErr(e));
      return false;
    }
  }

  setMediaAudioVolume(volume, callback) {
    if (!this._mediaAudioPlayer) {
      callback("MediaAudioPlayer.setVolume", false, "", "No active MediaAudioPlayer");
      return false;
    }
    try {
      this._mediaAudioPlayer.volume = Math.max(0, Math.min(1, _num(volume)));
      callback("MediaAudioPlayer.setVolume", true, _jsonSafe(this._mediaAudioState()), "");
      return true;
    } catch (e) {
      callback("MediaAudioPlayer.setVolume", false, "", _fmtErr(e));
      return false;
    }
  }

  _mediaAudioAction(action, methodName, args, callback, clearOnSuccess = false) {
    if (!this._mediaAudioPlayer) {
      callback(action, false, "", "No active MediaAudioPlayer");
      return false;
    }
    const fn = this._mediaAudioPlayer[methodName];
    if (typeof fn !== "function") {
      callback(action, false, "", `${action} is not supported`);
      return false;
    }
    let settled = false;
    const finish = (ok, data, err) => {
      if (settled) return;
      settled = true;
      callback(action, !!ok, ok ? _jsonSafe(data || {}) : "", ok ? "" : _fmtErr(err));
      if (ok && clearOnSuccess) this._mediaAudioPlayer = null;
    };
    try {
      const result = fn.apply(this._mediaAudioPlayer, args || []);
      if (result && typeof result.then === "function") {
        return result
          .then((res) => {
            finish(true, res || {});
            return res;
          })
          .catch((err) => {
            finish(false, null, err);
            return null;
          });
      }
      finish(true, result || {});
      return result === undefined ? true : result;
    } catch (e) {
      finish(false, null, e);
      return false;
    }
  }

  mediaAudioAddVideoDecoderSource(callback) {
    if (!this._mediaAudioPlayer) {
      callback("MediaAudioPlayer.addAudioSource", false, "", "No active MediaAudioPlayer");
      return false;
    }
    if (!this._videoDecoder) {
      callback("MediaAudioPlayer.addAudioSource", false, "", "No active VideoDecoder");
      return false;
    }
    return this._mediaAudioAction("MediaAudioPlayer.addAudioSource", "addAudioSource", [this._videoDecoder], callback);
  }

  mediaAudioRemoveVideoDecoderSource(callback) {
    if (!this._mediaAudioPlayer) {
      callback("MediaAudioPlayer.removeAudioSource", false, "", "No active MediaAudioPlayer");
      return false;
    }
    if (!this._videoDecoder) {
      callback("MediaAudioPlayer.removeAudioSource", false, "", "No active VideoDecoder");
      return false;
    }
    return this._mediaAudioAction("MediaAudioPlayer.removeAudioSource", "removeAudioSource", [this._videoDecoder], callback);
  }

  mediaAudioStart(callback) {
    return this._mediaAudioAction("MediaAudioPlayer.start", "start", [], callback);
  }

  mediaAudioStop(callback) {
    return this._mediaAudioAction("MediaAudioPlayer.stop", "stop", [], callback);
  }

  mediaAudioDestroy(callback) {
    return this._mediaAudioAction("MediaAudioPlayer.destroy", "destroy", [], callback, true);
  }

  // ── Game Recorder ──────────────────────────────────────────────

  _gameRecorderSupport() {
    if (!this._gameRecorder) return {};
    const read = (name) => {
      const fn = this._gameRecorder[name];
      if (typeof fn !== "function") return false;
      try { return !!fn.call(this._gameRecorder); } catch (_) { return false; }
    };
    return {
      frameSupported: read("isFrameSupported"),
      soundSupported: read("isSoundSupported"),
      volumeSupported: read("isVolumeSupported"),
      atempoSupported: read("isAtempoSupported"),
    };
  }

  getGameRecorder(callback) {
    if (typeof _api.getGameRecorder !== "function") {
      callback("getGameRecorder", false, "", _unsupported("getGameRecorder"));
      return false;
    }
    try {
      this._gameRecorder = _api.getGameRecorder() || null;
      this._gameRecorderListeners = this._gameRecorderListeners || {};
      if (!this._gameRecorder) {
        callback("getGameRecorder", false, "", `${_platformPrefix()}.getGameRecorder returned no GameRecorder`);
        return false;
      }
      callback("getGameRecorder", true, _jsonSafe(this._gameRecorderSupport()), "");
      return true;
    } catch (e) {
      this._gameRecorder = null;
      callback("getGameRecorder", false, "", _fmtErr(e));
      return false;
    }
  }

  _gameRecorderAction(action, methodName, args, callback) {
    if (!this._gameRecorder) {
      callback(action, false, "", "No active GameRecorder");
      return false;
    }
    const fn = this._gameRecorder[methodName];
    if (typeof fn !== "function") {
      callback(action, false, "", `${action} is not supported`);
      return false;
    }
    try {
      const result = fn.apply(this._gameRecorder, args || []);
      if (result && typeof result.then === "function") {
        return result
          .then((res) => {
            callback(action, true, _jsonSafe(res || {}), "");
            return res;
          })
          .catch((err) => {
            callback(action, false, "", _fmtErr((err && err.error) || err));
            return null;
          });
      }
      callback(action, true, "{}", "");
      return result === undefined ? true : result;
    } catch (e) {
      callback(action, false, "", _fmtErr((e && e.error) || e));
      return false;
    }
  }

  gameRecorderStart(optionsJson, callback) {
    return this._gameRecorderAction("GameRecorder.start", "start", [_jsonObject(optionsJson)], callback);
  }

  gameRecorderStop(callback) {
    return this._gameRecorderAction("GameRecorder.stop", "stop", [], callback);
  }

  gameRecorderPause(callback) {
    return this._gameRecorderAction("GameRecorder.pause", "pause", [], callback);
  }

  gameRecorderResume(callback) {
    return this._gameRecorderAction("GameRecorder.resume", "resume", [], callback);
  }

  gameRecorderAbort(callback) {
    return this._gameRecorderAction("GameRecorder.abort", "abort", [], callback);
  }

  _gameRecorderEvents(eventsJson) {
    const events = _jsonArray(eventsJson);
    return events.length ? events : ["start", "stop", "pause", "resume", "abort", "timeUpdate", "error"];
  }

  startGameRecorderListener(eventsJson, callback, eventCallback) {
    if (!this._gameRecorder) {
      callback("GameRecorder.on", false, "", "No active GameRecorder");
      return false;
    }
    if (typeof this._gameRecorder.on !== "function") {
      callback("GameRecorder.on", false, "", "GameRecorder.on is not supported");
      return false;
    }
    this._gameRecorderListeners = this._gameRecorderListeners || {};
    const events = this._gameRecorderEvents(eventsJson);
    try {
      for (const eventName of events) {
        if (this._gameRecorderListeners[eventName] && typeof this._gameRecorder.off === "function") {
          try { this._gameRecorder.off(eventName, this._gameRecorderListeners[eventName]); } catch (_) {}
        }
        const listener = (res) => {
          const data = res || {};
          eventCallback(eventName, _jsonSafe(data), eventName === "error" ? _fmtErr((data && data.error) || data) : "");
        };
        this._gameRecorderListeners[eventName] = listener;
        this._gameRecorder.on(eventName, listener);
      }
      callback("GameRecorder.on", true, _jsonSafe({ events }), "");
      return true;
    } catch (e) {
      callback("GameRecorder.on", false, "", _fmtErr(e));
      return false;
    }
  }

  stopGameRecorderListener(eventsJson, callback) {
    if (!this._gameRecorder) {
      callback("GameRecorder.off", false, "", "No active GameRecorder");
      return false;
    }
    if (typeof this._gameRecorder.off !== "function") {
      callback("GameRecorder.off", false, "", "GameRecorder.off is not supported");
      return false;
    }
    this._gameRecorderListeners = this._gameRecorderListeners || {};
    const events = this._gameRecorderEvents(eventsJson);
    try {
      for (const eventName of events) {
        const listener = this._gameRecorderListeners[eventName];
        if (listener) {
          this._gameRecorder.off(eventName, listener);
          delete this._gameRecorderListeners[eventName];
        }
      }
      callback("GameRecorder.off", true, _jsonSafe({ events }), "");
      return true;
    } catch (e) {
      callback("GameRecorder.off", false, "", _fmtErr(e));
      return false;
    }
  }

  operateGameRecorderVideo(paramsJson, callback) {
    if (typeof _api.operateGameRecorderVideo !== "function") {
      callback("operateGameRecorderVideo", false, "", _unsupported("operateGameRecorderVideo"));
      return false;
    }
    try {
      const params = _jsonObject(paramsJson);
      _api.operateGameRecorderVideo(Object.assign({}, params, {
        success: (res) => callback("operateGameRecorderVideo", true, _jsonSafe(res || {}), ""),
        fail: (err) => callback("operateGameRecorderVideo", false, "", _fmtErr(err)),
      }));
      return true;
    } catch (e) {
      callback("operateGameRecorderVideo", false, "", _fmtErr(e));
      return false;
    }
  }

  createGameRecorderShareButton(styleJson, shareJson, callback, eventCallback) {
    if (typeof _api.createGameRecorderShareButton !== "function") {
      callback("createGameRecorderShareButton", false, "", _unsupported("createGameRecorderShareButton"));
      return false;
    }
    const style = _jsonObject(styleJson);
    const share = _jsonObject(shareJson);
    try {
      if (this._gameRecorderShareButton && this._gameRecorderShareButtonTapListener && typeof this._gameRecorderShareButton.offTap === "function") {
        try { this._gameRecorderShareButton.offTap(this._gameRecorderShareButtonTapListener); } catch (_) {}
      }
      this._gameRecorderShareButton = _api.createGameRecorderShareButton({ style, share }) || null;
      if (!this._gameRecorderShareButton) {
        callback("createGameRecorderShareButton", false, "", `${_platformPrefix()}.createGameRecorderShareButton returned no GameRecorderShareButton`);
        return false;
      }
      this._gameRecorderShareButtonTapListener = (res) => {
        const data = res || {};
        eventCallback("shareButtonTap", _jsonSafe(data), _fmtErr((data && data.error) || data));
      };
      if (typeof this._gameRecorderShareButton.onTap === "function") {
        this._gameRecorderShareButton.onTap(this._gameRecorderShareButtonTapListener);
      }
      callback("createGameRecorderShareButton", true, _jsonSafe({ style, share }), "");
      return true;
    } catch (e) {
      this._gameRecorderShareButton = null;
      this._gameRecorderShareButtonTapListener = null;
      callback("createGameRecorderShareButton", false, "", _fmtErr(e));
      return false;
    }
  }

  _gameRecorderShareButtonAction(action, methodName, callback) {
    if (!this._gameRecorderShareButton) {
      callback(action, false, "", "No active GameRecorderShareButton");
      return false;
    }
    const fn = this._gameRecorderShareButton[methodName];
    if (typeof fn !== "function") {
      callback(action, false, "", `${action} is not supported`);
      return false;
    }
    try {
      fn.call(this._gameRecorderShareButton);
      callback(action, true, "{}", "");
      return true;
    } catch (e) {
      callback(action, false, "", _fmtErr(e));
      return false;
    }
  }

  showGameRecorderShareButton(callback) {
    return this._gameRecorderShareButtonAction("GameRecorderShareButton.show", "show", callback);
  }

  hideGameRecorderShareButton(callback) {
    return this._gameRecorderShareButtonAction("GameRecorderShareButton.hide", "hide", callback);
  }

  offGameRecorderShareButtonTap(callback) {
    if (!this._gameRecorderShareButton) {
      callback("GameRecorderShareButton.offTap", false, "", "No active GameRecorderShareButton");
      return false;
    }
    if (typeof this._gameRecorderShareButton.offTap !== "function") {
      callback("GameRecorderShareButton.offTap", false, "", "GameRecorderShareButton.offTap is not supported");
      return false;
    }
    try {
      if (this._gameRecorderShareButtonTapListener) {
        this._gameRecorderShareButton.offTap(this._gameRecorderShareButtonTapListener);
        this._gameRecorderShareButtonTapListener = null;
      }
      callback("GameRecorderShareButton.offTap", true, "{}", "");
      return true;
    } catch (e) {
      callback("GameRecorderShareButton.offTap", false, "", _fmtErr(e));
      return false;
    }
  }

  // ── Inner Audio ────────────────────────────────────────────────

  _innerAudioEventDefs() {
    return [
      ["canplay", "onCanplay", "offCanplay"],
      ["play", "onPlay", "offPlay"],
      ["pause", "onPause", "offPause"],
      ["stop", "onStop", "offStop"],
      ["ended", "onEnded", "offEnded"],
      ["timeUpdate", "onTimeUpdate", "offTimeUpdate"],
      ["error", "onError", "offError"],
      ["waiting", "onWaiting", "offWaiting"],
      ["seeking", "onSeeking", "offSeeking"],
      ["seeked", "onSeeked", "offSeeked"],
    ];
  }

  _innerAudioEvents(eventsJson) {
    const all = this._innerAudioEventDefs().map(([event]) => event);
    const requested = _jsonArray(eventsJson, all).map((event) => String(event));
    return requested.length ? requested : all;
  }

  _innerAudioState() {
    const audio = this._innerAudio;
    if (!audio) return {};
    return {
      src: audio.src || "",
      startTime: audio.startTime !== undefined ? _num(audio.startTime) : 0,
      autoplay: !!audio.autoplay,
      loop: !!audio.loop,
      obeyMuteSwitch: audio.obeyMuteSwitch !== undefined ? !!audio.obeyMuteSwitch : true,
      volume: audio.volume !== undefined ? _num(audio.volume) : 1,
      playbackRate: audio.playbackRate !== undefined ? _num(audio.playbackRate) : 1,
      duration: audio.duration !== undefined ? _num(audio.duration) : 0,
      currentTime: audio.currentTime !== undefined ? _num(audio.currentTime) : 0,
      paused: !!audio.paused,
      buffered: audio.buffered !== undefined ? _num(audio.buffered) : 0,
      referrerPolicy: audio.referrerPolicy || "",
    };
  }

  _applyInnerAudioProperties(properties) {
    if (!this._innerAudio) return;
    [
      "src",
      "startTime",
      "autoplay",
      "loop",
      "obeyMuteSwitch",
      "volume",
      "playbackRate",
      "currentTime",
      "referrerPolicy",
    ].forEach((key) => {
      if (Object.prototype.hasOwnProperty.call(properties, key)) {
        this._innerAudio[key] = properties[key];
      }
    });
  }

  _offInnerAudioListeners(events) {
    if (!this._innerAudio || !this._innerAudioListeners) return [];
    const wanted = events && events.length ? events : this._innerAudioEventDefs().map(([event]) => event);
    const removed = [];
    this._innerAudioEventDefs().forEach(([event, _onName, offName]) => {
      if (!wanted.includes(event)) return;
      const listener = this._innerAudioListeners[event];
      const off = this._innerAudio[offName];
      if (listener && typeof off === "function") {
        off.call(this._innerAudio, listener);
        removed.push(event);
      }
      delete this._innerAudioListeners[event];
    });
    return removed;
  }

  setInnerAudioOption(optionsJson, callback) {
    if (typeof _api.setInnerAudioOption !== "function") {
      callback("setInnerAudioOption", false, "", _unsupported("setInnerAudioOption"));
      return;
    }
    const options = _jsonObject(optionsJson);
    let settled = false;
    const finish = (ok, data, err) => {
      if (settled) return;
      settled = true;
      callback("setInnerAudioOption", !!ok, ok ? _jsonSafe(data || {}) : "", ok ? "" : _fmtErr(err));
    };
    try {
      const result = _api.setInnerAudioOption(Object.assign({}, options, {
        success: (res) => finish(true, res || {}),
        fail: (err) => finish(false, null, err),
        complete: (res) => {
          if (!settled && res && typeof res.errMsg === "string" && res.errMsg.includes(":fail")) {
            finish(false, null, res);
          }
        },
      }));
      if (result && typeof result.then === "function") {
        result.then((res) => finish(true, res || {})).catch((err) => finish(false, null, err));
      } else if (result !== undefined && !settled) {
        finish(true, result);
      }
    } catch (e) {
      finish(false, null, e);
    }
  }

  createInnerAudioContext(createOptionsJson, propertiesJson, callback, eventCallback) {
    if (typeof _api.createInnerAudioContext !== "function") {
      callback("createInnerAudioContext", false, "", _unsupported("createInnerAudioContext"));
      return;
    }
    try {
      if (this._innerAudio) {
        try { this._offInnerAudioListeners(); } catch (_) {}
        if (typeof this._innerAudio.destroy === "function") {
          try { this._innerAudio.destroy(); } catch (_) {}
        }
      }
      this._innerAudio = _api.createInnerAudioContext(_jsonObject(createOptionsJson)) || null;
      this._innerAudioListeners = {};
      if (!this._innerAudio) {
        callback("createInnerAudioContext", false, "", `${_platformPrefix()}.createInnerAudioContext returned no InnerAudioContext`);
        return;
      }
      this._applyInnerAudioProperties(_jsonObject(propertiesJson));
      if (typeof eventCallback === "function") {
        this._innerAudioEventDefs().forEach(([event, onName]) => {
          const on = this._innerAudio[onName];
          if (typeof on !== "function") return;
          const listener = (res) => {
            eventCallback(event, _jsonSafe(res || {}), event === "error" ? _fmtErr(res) : "");
          };
          this._innerAudioListeners[event] = listener;
          on.call(this._innerAudio, listener);
        });
      }
      callback("createInnerAudioContext", true, _jsonSafe(this._innerAudioState()), "");
    } catch (e) {
      this._innerAudio = null;
      this._innerAudioListeners = {};
      callback("createInnerAudioContext", false, "", _fmtErr(e));
    }
  }

  setInnerAudioProperties(propertiesJson, callback) {
    if (!this._innerAudio) {
      callback("InnerAudioContext.setProperties", false, "", "No active InnerAudioContext");
      return;
    }
    try {
      this._applyInnerAudioProperties(_jsonObject(propertiesJson));
      callback("InnerAudioContext.setProperties", true, _jsonSafe(this._innerAudioState()), "");
    } catch (e) {
      callback("InnerAudioContext.setProperties", false, "", _fmtErr(e));
    }
  }

  getInnerAudioState(callback) {
    if (!this._innerAudio) {
      callback("InnerAudioContext.getState", false, "", "No active InnerAudioContext");
      return;
    }
    callback("InnerAudioContext.getState", true, _jsonSafe(this._innerAudioState()), "");
  }

  _innerAudioAction(action, methodName, args, callback) {
    if (!this._innerAudio) {
      callback(action, false, "", "No active InnerAudioContext");
      return;
    }
    const fn = this._innerAudio[methodName];
    if (typeof fn !== "function") {
      callback(action, false, "", `${action} is not supported`);
      return;
    }
    let settled = false;
    const finish = (ok, err) => {
      if (settled) return;
      settled = true;
      callback(action, !!ok, ok ? _jsonSafe(this._innerAudioState()) : "", ok ? "" : _fmtErr(err));
    };
    try {
      const result = fn.apply(this._innerAudio, args || []);
      if (result && typeof result.then === "function") {
        result.then(() => finish(true)).catch((err) => finish(false, err));
      } else {
        finish(true);
      }
    } catch (e) {
      finish(false, e);
    }
  }

  innerAudioPlay(callback) {
    return this._innerAudioAction("InnerAudioContext.play", "play", [], callback);
  }

  innerAudioPause(callback) {
    return this._innerAudioAction("InnerAudioContext.pause", "pause", [], callback);
  }

  innerAudioStop(callback) {
    return this._innerAudioAction("InnerAudioContext.stop", "stop", [], callback);
  }

  innerAudioSeek(position, callback) {
    return this._innerAudioAction("InnerAudioContext.seek", "seek", [_num(position)], callback);
  }

  stopInnerAudioListener(eventsJson, callback) {
    if (!this._innerAudio) {
      callback("InnerAudioContext.off", false, "", "No active InnerAudioContext");
      return;
    }
    try {
      const events = this._innerAudioEvents(eventsJson);
      this._offInnerAudioListeners(events);
      callback("InnerAudioContext.off", true, _jsonSafe({ events }), "");
    } catch (e) {
      callback("InnerAudioContext.off", false, "", _fmtErr(e));
    }
  }

  innerAudioDestroy(callback) {
    if (!this._innerAudio) {
      callback("InnerAudioContext.destroy", false, "", "No active InnerAudioContext");
      return;
    }
    try {
      this._offInnerAudioListeners();
      if (typeof this._innerAudio.destroy === "function") {
        this._innerAudio.destroy();
      }
      this._innerAudio = null;
      this._innerAudioListeners = {};
      callback("InnerAudioContext.destroy", true, "{}", "");
    } catch (e) {
      callback("InnerAudioContext.destroy", false, "", _fmtErr(e));
    }
  }

  // ── Network Status ─────────────────────────────────────────────

  getNetworkType(callback) {
    if (typeof _api.getNetworkType !== "function") {
      callback("", "", _unsupported("getNetworkType"));
      return;
    }
    try {
      _api.getNetworkType({
        success: (res) => callback((res && res.networkType) || "", _jsonSafe(res || {}), ""),
        fail: (err) => callback("", "", _fmtErr(err)),
      });
    } catch (e) {
      callback("", "", _fmtErr(e));
    }
  }

  onNetworkStatusChange(callback) {
    if (typeof _api.onNetworkStatusChange !== "function") return false;
    try {
      if (this._networkStatusListener && typeof _api.offNetworkStatusChange === "function") {
        try { _api.offNetworkStatusChange(this._networkStatusListener); } catch (_) {}
      }
      this._networkStatusListener = (res) => {
        const data = res || {};
        callback(!!data.isConnected, data.networkType || "", _jsonSafe(data));
      };
      _api.onNetworkStatusChange(this._networkStatusListener);
      return true;
    } catch (e) {
      console.warn("[SDK] onNetworkStatusChange:", _fmtErr(e));
      this._networkStatusListener = null;
      return false;
    }
  }

  offNetworkStatusChange() {
    if (typeof _api.offNetworkStatusChange !== "function" || !this._networkStatusListener) return false;
    try {
      _api.offNetworkStatusChange(this._networkStatusListener);
      this._networkStatusListener = null;
      return true;
    } catch (e) {
      console.warn("[SDK] offNetworkStatusChange:", _fmtErr(e));
      return false;
    }
  }

  // ── Sensors / Battery ──────────────────────────────────────────

  _startSensor(sensor, startApi, onApi, offApi, listenerProp, options, callback, eventCallback, eventMapper) {
    const startFn = _api[startApi];
    if (typeof startFn !== "function") {
      if (callback) callback(sensor, false, _unsupported(startApi));
      return;
    }
    if (eventCallback && typeof _api[onApi] !== "function") {
      if (callback) callback(sensor, false, _unsupported(onApi));
      return;
    }

    try {
      if (eventCallback) {
        if (this[listenerProp] && typeof _api[offApi] === "function") {
          try { _api[offApi](this[listenerProp]); } catch (_) {}
        }
        this[listenerProp] = (res) => eventMapper(res || {}, eventCallback);
        _api[onApi](this[listenerProp]);
      }

      startFn.call(_api, {
        ...(options || {}),
        success: () => { if (callback) callback(sensor, true, ""); },
        fail: (err) => { if (callback) callback(sensor, false, _fmtErr(err)); },
      });
    } catch (e) {
      if (callback) callback(sensor, false, _fmtErr(e));
    }
  }

  _stopSensor(sensor, stopApi, offApi, listenerProp, callback) {
    const stopFn = _api[stopApi];
    if (typeof stopFn !== "function") {
      if (callback) callback(sensor, false, _unsupported(stopApi));
      return;
    }

    const removeListener = () => {
      if (this[listenerProp] && typeof _api[offApi] === "function") {
        try { _api[offApi](this[listenerProp]); } catch (_) {}
      }
      this[listenerProp] = null;
    };

    try {
      stopFn.call(_api, {
        success: () => {
          removeListener();
          if (callback) callback(sensor, true, "");
        },
        fail: (err) => { if (callback) callback(sensor, false, _fmtErr(err)); },
      });
    } catch (e) {
      if (callback) callback(sensor, false, _fmtErr(e));
    }
  }

  startAccelerometer(interval, callback, eventCallback) {
    this._startSensor(
      "accelerometer",
      "startAccelerometer",
      "onAccelerometerChange",
      "offAccelerometerChange",
      "_accelerometerListener",
      { interval: interval || "normal" },
      callback,
      eventCallback,
      (data, cb) => cb(_num(data.x), _num(data.y), _num(data.z), _jsonSafe(data))
    );
  }

  stopAccelerometer(callback) {
    this._stopSensor("accelerometer", "stopAccelerometer", "offAccelerometerChange", "_accelerometerListener", callback);
  }

  startGyroscope(interval, callback, eventCallback) {
    this._startSensor(
      "gyroscope",
      "startGyroscope",
      "onGyroscopeChange",
      "offGyroscopeChange",
      "_gyroscopeListener",
      { interval: interval || "normal" },
      callback,
      eventCallback,
      (data, cb) => cb(_num(data.x), _num(data.y), _num(data.z), _jsonSafe(data))
    );
  }

  stopGyroscope(callback) {
    this._stopSensor("gyroscope", "stopGyroscope", "offGyroscopeChange", "_gyroscopeListener", callback);
  }

  startCompass(callback, eventCallback) {
    this._startSensor(
      "compass",
      "startCompass",
      "onCompassChange",
      "offCompassChange",
      "_compassListener",
      {},
      callback,
      eventCallback,
      (data, cb) => cb(
        _num(data.direction),
        data.accuracy === undefined ? "" : data.accuracy,
        _jsonSafe(data)
      )
    );
  }

  stopCompass(callback) {
    this._stopSensor("compass", "stopCompass", "offCompassChange", "_compassListener", callback);
  }

  startDeviceMotionListening(interval, callback, eventCallback) {
    this._startSensor(
      "deviceMotion",
      "startDeviceMotionListening",
      "onDeviceMotionChange",
      "offDeviceMotionChange",
      "_deviceMotionListener",
      { interval: interval || "normal" },
      callback,
      eventCallback,
      (data, cb) => cb(_num(data.alpha), _num(data.beta), _num(data.gamma), _jsonSafe(data))
    );
  }

  stopDeviceMotionListening(callback) {
    this._stopSensor("deviceMotion", "stopDeviceMotionListening", "offDeviceMotionChange", "_deviceMotionListener", callback);
  }

  getBatteryInfo(callback) {
    if (_isBlockedTikTokBattery("getBatteryInfo")) {
      callback(0, false, "", _tiktokBatteryUnsupported("getBatteryInfo"));
      return;
    }
    if (typeof _api.getBatteryInfo !== "function") {
      callback(0, false, "", _unsupported("getBatteryInfo"));
      return;
    }
    try {
      _api.getBatteryInfo({
        success: (res) => {
          const data = res || {};
          callback(Math.trunc(_num(data.level)), !!data.isCharging, _jsonSafe(data), "");
        },
        fail: (err) => callback(0, false, "", _fmtErr(err)),
      });
    } catch (e) {
      callback(0, false, "", _fmtErr(e));
    }
  }

  getBatteryInfoSync() {
    if (_isBlockedTikTokBattery("getBatteryInfoSync")) {
      return _jsonSafe({
        supported: false,
        error: _tiktokBatteryUnsupported("getBatteryInfoSync"),
      });
    }
    if (typeof _api.getBatteryInfoSync !== "function") return "{}";
    try { return _jsonSafe(_api.getBatteryInfoSync() || {}); }
    catch (_) { return "{}"; }
  }

  // ── Audio interruption ─────────────────────────────────────────

  onAudioInterruptionBegin(callback) {
    if (typeof _api.onAudioInterruptionBegin !== "function") return false;
    try {
      if (this._audioInterruptionBeginListener && typeof _api.offAudioInterruptionBegin === "function") {
        try { _api.offAudioInterruptionBegin(this._audioInterruptionBeginListener); } catch (_) {}
      }
      this._audioInterruptionBeginListener = (res) => callback("begin", _jsonSafe(res || {}), "");
      _api.onAudioInterruptionBegin(this._audioInterruptionBeginListener);
      return true;
    } catch (e) {
      console.warn("[SDK] onAudioInterruptionBegin:", _fmtErr(e));
      this._audioInterruptionBeginListener = null;
      return false;
    }
  }

  offAudioInterruptionBegin() {
    if (typeof _api.offAudioInterruptionBegin !== "function" || !this._audioInterruptionBeginListener) return false;
    try {
      _api.offAudioInterruptionBegin(this._audioInterruptionBeginListener);
      this._audioInterruptionBeginListener = null;
      return true;
    } catch (e) {
      console.warn("[SDK] offAudioInterruptionBegin:", _fmtErr(e));
      return false;
    }
  }

  onAudioInterruptionEnd(callback) {
    if (typeof _api.onAudioInterruptionEnd !== "function") return false;
    try {
      if (this._audioInterruptionEndListener && typeof _api.offAudioInterruptionEnd === "function") {
        try { _api.offAudioInterruptionEnd(this._audioInterruptionEndListener); } catch (_) {}
      }
      this._audioInterruptionEndListener = (res) => callback("end", _jsonSafe(res || {}), "");
      _api.onAudioInterruptionEnd(this._audioInterruptionEndListener);
      return true;
    } catch (e) {
      console.warn("[SDK] onAudioInterruptionEnd:", _fmtErr(e));
      this._audioInterruptionEndListener = null;
      return false;
    }
  }

  offAudioInterruptionEnd() {
    if (typeof _api.offAudioInterruptionEnd !== "function" || !this._audioInterruptionEndListener) return false;
    try {
      _api.offAudioInterruptionEnd(this._audioInterruptionEndListener);
      this._audioInterruptionEndListener = null;
      return true;
    } catch (e) {
      console.warn("[SDK] offAudioInterruptionEnd:", _fmtErr(e));
      return false;
    }
  }

  // ── Theme / performance ────────────────────────────────────────

  onThemeChange(callback) {
    if (typeof _api.onThemeChange !== "function") return false;
    try {
      if (this._themeChangeListener && typeof _api.offThemeChange === "function") {
        try { _api.offThemeChange(this._themeChangeListener); } catch (_) {}
      }
      this._themeChangeListener = (res) => {
        const data = res || {};
        callback(data.theme || "", _jsonSafe(data), "");
      };
      _api.onThemeChange(this._themeChangeListener);
      return true;
    } catch (e) {
      console.warn("[SDK] onThemeChange:", _fmtErr(e));
      this._themeChangeListener = null;
      return false;
    }
  }

  offThemeChange() {
    if (typeof _api.offThemeChange !== "function" || !this._themeChangeListener) return false;
    try {
      _api.offThemeChange(this._themeChangeListener);
      this._themeChangeListener = null;
      return true;
    } catch (e) {
      console.warn("[SDK] offThemeChange:", _fmtErr(e));
      return false;
    }
  }

  _getPerformanceObject() {
    if (typeof _api.getPerformance !== "function") return null;
    try { return _api.getPerformance() || null; }
    catch (e) {
      console.warn("[SDK] getPerformance:", _fmtErr(e));
      return null;
    }
  }

  getPerformanceEntries(entryType) {
    const performance = this._getPerformanceObject();
    if (!performance) return "[]";
    try {
      if (entryType && typeof performance.getEntriesByType === "function") {
        return _jsonSafe(performance.getEntriesByType(entryType) || []);
      }
      if (typeof performance.getEntries === "function") {
        return _jsonSafe(performance.getEntries() || []);
      }
      return "[]";
    } catch (e) {
      console.warn("[SDK] getPerformanceEntries:", _fmtErr(e));
      return "[]";
    }
  }

  reportPerformance(id, value, dimensionsJson) {
    if (typeof _api.reportPerformance !== "function") return false;
    let dimensions;
    if (dimensionsJson !== undefined && dimensionsJson !== null && dimensionsJson !== "") {
      try { dimensions = JSON.parse(dimensionsJson); }
      catch (_) { dimensions = String(dimensionsJson); }
    }
    try {
      if (dimensions === undefined) _api.reportPerformance(id, value);
      else _api.reportPerformance(id, value, dimensions);
      return true;
    } catch (e) {
      console.warn("[SDK] reportPerformance:", _fmtErr(e));
      return false;
    }
  }

  // ── Mini Program navigation / app control ──────────────────────

  _miniProgramAction(apiName, options, callback) {
    const fn = _api[apiName];
    if (typeof fn !== "function") {
      callback(apiName, false, "", _unsupported(apiName));
      return;
    }

    try {
      fn.call(_api, {
        ...(options || {}),
        success: (res) => callback(apiName, true, _jsonSafe(res || {}), ""),
        fail: (err) => callback(apiName, false, "", _fmtErr(err)),
      });
    } catch (e) {
      callback(apiName, false, "", _fmtErr(e));
    }
  }

  navigateToMiniProgram(appId, path, extraDataJson, envVersion, shortLink, noRelaunchIfPathUnchanged, callback) {
    const options = {};
    if (appId) options.appId = appId;
    if (path) options.path = path;
    const extraData = _jsonObject(extraDataJson);
    if (Object.keys(extraData).length > 0) options.extraData = extraData;
    if (envVersion) options.envVersion = envVersion;
    if (shortLink) options.shortLink = shortLink;
    if (noRelaunchIfPathUnchanged) options.noRelaunchIfPathUnchanged = true;
    this._miniProgramAction("navigateToMiniProgram", options, callback);
  }

  navigateBackMiniProgram(extraDataJson, callback) {
    this._miniProgramAction("navigateBackMiniProgram", {
      extraData: _jsonObject(extraDataJson),
    }, callback);
  }

  exitMiniProgram(callback) {
    this._miniProgramAction("exitMiniProgram", {}, callback);
  }

  restartMiniProgram(path, callback) {
    this._miniProgramAction("restartMiniProgram", { path: path || "" }, callback);
  }

  // ── User cloud storage / open data context ─────────────────────

  _cloudStorageAction(apiName, options, callback) {
    const fn = _api[apiName];
    if (typeof fn !== "function") {
      callback(apiName, false, "", _unsupported(apiName));
      return;
    }

    let settled = false;
    const finish = (ok, data, err) => {
      if (settled) return;
      settled = true;
      callback(apiName, !!ok, ok ? _jsonSafe(data || {}) : "", ok ? "" : _fmtErr(err));
    };

    try {
      const result = fn.call(_api, {
        ...(options || {}),
        success: (res) => finish(true, res || {}),
        fail: (err) => finish(false, null, err),
        complete: (res) => {
          if (!settled && res && typeof res.errMsg === "string" && res.errMsg.includes(":fail")) {
            finish(false, null, res);
          }
        },
      });
      if (result && typeof result.then === "function") {
        result.then((res) => finish(true, res || {})).catch((err) => finish(false, null, err));
      }
    } catch (e) {
      finish(false, null, e);
    }
  }

  setUserCloudStorage(kvDataJson, callback) {
    this._cloudStorageAction("setUserCloudStorage", {
      KVDataList: _kvDataList(kvDataJson),
    }, callback);
  }

  removeUserCloudStorage(keyListJson, callback) {
    this._cloudStorageAction("removeUserCloudStorage", {
      keyList: _jsonArray(keyListJson),
    }, callback);
  }

  getUserCloudStorageKeys(callback) {
    this._cloudStorageAction("getUserCloudStorageKeys", {}, callback);
  }

  getUserCloudStorage(keyListJson, callback) {
    this._cloudStorageAction("getUserCloudStorage", {
      keyList: _jsonArray(keyListJson),
    }, callback);
  }

  getFriendCloudStorage(keyListJson, callback) {
    this._cloudStorageAction("getFriendCloudStorage", {
      keyList: _jsonArray(keyListJson),
    }, callback);
  }

  getGroupCloudStorage(keyListJson, shareTicket, groupid, callback) {
    const options = { keyList: _jsonArray(keyListJson) };
    if (shareTicket) options.shareTicket = shareTicket;
    if (groupid) options.groupid = groupid;
    this._cloudStorageAction("getGroupCloudStorage", options, callback);
  }

  postOpenDataContextMessage(messageJson, sharedCanvasMode) {
    if (typeof _api.getOpenDataContext !== "function") return false;
    try {
      const options = { sharedCanvasMode: sharedCanvasMode || "offscreenCanvas" };
      const context = _api.getOpenDataContext(options);
      if (!context || typeof context.postMessage !== "function") return false;
      context.postMessage(_jsonObject(messageJson));
      return true;
    } catch (e) {
      console.warn("[SDK] postOpenDataContextMessage:", _fmtErr(e));
      return false;
    }
  }

  // ── Customer service / subscribe message ───────────────────────

  openCustomerServiceConversation(sessionFrom, showMessageCard, sendMessageTitle, sendMessagePath, sendMessageImg, callback) {
    const options = {};
    if (sessionFrom) options.sessionFrom = sessionFrom;
    if (showMessageCard) options.showMessageCard = true;
    if (sendMessageTitle) options.sendMessageTitle = sendMessageTitle;
    if (sendMessagePath) options.sendMessagePath = sendMessagePath;
    if (sendMessageImg) options.sendMessageImg = sendMessageImg;
    this._cloudStorageAction("openCustomerServiceConversation", options, callback);
  }

  requestSubscribeMessage(tmplIdsJson, callback) {
    this._cloudStorageAction("requestSubscribeMessage", {
      tmplIds: _jsonArray(tmplIdsJson),
    }, callback);
  }

  requestSubscribeSystemMessage(msgTypeListJson, callback) {
    this._cloudStorageAction("requestSubscribeSystemMessage", {
      msgTypeList: _jsonArray(msgTypeListJson),
    }, callback);
  }

  // ── Update manager / memory warning ───────────────────────────

  _getUpdateManager(callback) {
    if (typeof _api.getUpdateManager !== "function") {
      if (callback) callback("check", false, "{}", _unsupported("getUpdateManager"));
      return null;
    }

    try {
      if (!this._updateManager) this._updateManager = _api.getUpdateManager();
      return this._updateManager || null;
    } catch (e) {
      if (callback) callback("check", false, "{}", _fmtErr(e));
      return null;
    }
  }

  startUpdateListener(callback) {
    const manager = this._getUpdateManager(callback);
    if (!manager) return false;

    const required = ["onCheckForUpdate", "onUpdateReady", "onUpdateFailed"];
    for (const method of required) {
      if (typeof manager[method] !== "function") {
        if (callback) callback("check", false, "{}", _unsupported(`UpdateManager.${method}`));
        return false;
      }
    }

    this._updateCallback = callback;
    if (this._updateListenerStarted) return true;

    try {
      manager.onCheckForUpdate((res) => {
        const data = res || {};
        if (this._updateCallback) this._updateCallback("check", !!data.hasUpdate, _jsonSafe(data), "");
      });
      manager.onUpdateReady(() => {
        if (this._updateCallback) this._updateCallback("ready", true, "{}", "");
      });
      manager.onUpdateFailed(() => {
        if (this._updateCallback) this._updateCallback("failed", false, "{}", "");
      });
      this._updateListenerStarted = true;
      return true;
    } catch (e) {
      this._updateCallback = null;
      if (callback) callback("check", false, "{}", _fmtErr(e));
      return false;
    }
  }

  applyUpdate() {
    const manager = this._getUpdateManager();
    if (!manager || typeof manager.applyUpdate !== "function") return false;
    try {
      manager.applyUpdate();
      return true;
    } catch (e) {
      console.warn("[SDK] applyUpdate:", _fmtErr(e));
      return false;
    }
  }

  onMemoryWarning(callback) {
    if (typeof _api.onMemoryWarning !== "function") return false;

    try {
      if (this._memoryWarningListener && typeof _api.offMemoryWarning === "function") {
        try { _api.offMemoryWarning(this._memoryWarningListener); } catch (_) {}
      }
      this._memoryWarningListener = (res) => {
        const data = res || {};
        callback(Math.trunc(_num(data.level)), _jsonSafe(data), "");
      };
      _api.onMemoryWarning(this._memoryWarningListener);
      return true;
    } catch (e) {
      console.warn("[SDK] onMemoryWarning:", _fmtErr(e));
      this._memoryWarningListener = null;
      return false;
    }
  }

  offMemoryWarning() {
    if (typeof _api.offMemoryWarning !== "function" || !this._memoryWarningListener) return false;
    try {
      _api.offMemoryWarning(this._memoryWarningListener);
      this._memoryWarningListener = null;
      return true;
    } catch (e) {
      console.warn("[SDK] offMemoryWarning:", _fmtErr(e));
      return false;
    }
  }

  // ── Window / runtime error events ──────────────────────────────

  onWindowResize(callback) {
    if (typeof _api.onWindowResize !== "function") return false;
    try {
      if (this._windowResizeListener && typeof _api.offWindowResize === "function") {
        try { _api.offWindowResize(this._windowResizeListener); } catch (_) {}
      }
      this._windowResizeListener = (res) => {
        const data = res || {};
        const size = data.size || {};
        callback(
          Math.trunc(_num(size.windowWidth)),
          Math.trunc(_num(size.windowHeight)),
          _jsonSafe(data),
          ""
        );
      };
      _api.onWindowResize(this._windowResizeListener);
      return true;
    } catch (e) {
      console.warn("[SDK] onWindowResize:", _fmtErr(e));
      this._windowResizeListener = null;
      return false;
    }
  }

  offWindowResize() {
    if (typeof _api.offWindowResize !== "function" || !this._windowResizeListener) return false;
    try {
      _api.offWindowResize(this._windowResizeListener);
      this._windowResizeListener = null;
      return true;
    } catch (e) {
      console.warn("[SDK] offWindowResize:", _fmtErr(e));
      return false;
    }
  }

  onUnhandledRejection(callback) {
    if (typeof _api.onUnhandledRejection !== "function") return false;
    try {
      if (this._unhandledRejectionListener && typeof _api.offUnhandledRejection === "function") {
        try { _api.offUnhandledRejection(this._unhandledRejectionListener); } catch (_) {}
      }
      this._unhandledRejectionListener = (res) => {
        const data = res || {};
        const reason = _reasonToString(data.reason);
        callback(reason, _jsonSafe({ ...data, reason }), "");
      };
      _api.onUnhandledRejection(this._unhandledRejectionListener);
      return true;
    } catch (e) {
      console.warn("[SDK] onUnhandledRejection:", _fmtErr(e));
      this._unhandledRejectionListener = null;
      return false;
    }
  }

  offUnhandledRejection() {
    if (typeof _api.offUnhandledRejection !== "function" || !this._unhandledRejectionListener) return false;
    try {
      _api.offUnhandledRejection(this._unhandledRejectionListener);
      this._unhandledRejectionListener = null;
      return true;
    } catch (e) {
      console.warn("[SDK] offUnhandledRejection:", _fmtErr(e));
      return false;
    }
  }

  // ── Screen brightness / capture / recording ───────────────────

  getScreenBrightness(callback) {
    if (typeof _api.getScreenBrightness !== "function") {
      callback(0, "", _unsupported("getScreenBrightness"));
      return;
    }
    try {
      _api.getScreenBrightness({
        success: (res) => {
          const data = res || {};
          callback(_num(data.value), _jsonSafe(data), "");
        },
        fail: (err) => callback(0, "", _fmtErr(err)),
      });
    } catch (e) {
      callback(0, "", _fmtErr(e));
    }
  }

  setScreenBrightness(value, callback) {
    const numericValue = _num(value);
    if (typeof _api.setScreenBrightness !== "function") {
      callback(numericValue, false, _unsupported("setScreenBrightness"));
      return;
    }
    try {
      _api.setScreenBrightness({
        value: numericValue,
        success: () => callback(numericValue, true, ""),
        fail: (err) => callback(numericValue, false, _fmtErr(err)),
      });
    } catch (e) {
      callback(numericValue, false, _fmtErr(e));
    }
  }

  onUserCaptureScreen(callback) {
    if (typeof _api.onUserCaptureScreen !== "function") return false;
    try {
      if (this._userCaptureScreenListener && typeof _api.offUserCaptureScreen === "function") {
        try { _api.offUserCaptureScreen(); } catch (_) {}
      }
      this._userCaptureScreenListener = (res) => callback(_jsonSafe(res || {}), "");
      _api.onUserCaptureScreen(this._userCaptureScreenListener);
      return true;
    } catch (e) {
      console.warn("[SDK] onUserCaptureScreen:", _fmtErr(e));
      this._userCaptureScreenListener = null;
      return false;
    }
  }

  offUserCaptureScreen() {
    if (typeof _api.offUserCaptureScreen !== "function" || !this._userCaptureScreenListener) return false;
    try {
      _api.offUserCaptureScreen();
      this._userCaptureScreenListener = null;
      return true;
    } catch (e) {
      console.warn("[SDK] offUserCaptureScreen:", _fmtErr(e));
      return false;
    }
  }

  getScreenRecordingState(callback) {
    if (typeof _api.getScreenRecordingState !== "function") {
      callback("", "", _unsupported("getScreenRecordingState"));
      return;
    }
    try {
      _api.getScreenRecordingState({
        success: (res) => {
          const data = res || {};
          callback(data.state || "", _jsonSafe(data), "");
        },
        fail: (err) => callback("", "", _fmtErr(err)),
      });
    } catch (e) {
      callback("", "", _fmtErr(e));
    }
  }

  onScreenRecordingStateChanged(callback) {
    if (typeof _api.onScreenRecordingStateChanged !== "function") return false;
    try {
      if (this._screenRecordingStateListener && typeof _api.offScreenRecordingStateChanged === "function") {
        try { _api.offScreenRecordingStateChanged(this._screenRecordingStateListener); } catch (_) {}
      }
      this._screenRecordingStateListener = (res) => {
        const data = res || {};
        callback(data.state || "", _jsonSafe(data), "");
      };
      _api.onScreenRecordingStateChanged(this._screenRecordingStateListener);
      return true;
    } catch (e) {
      console.warn("[SDK] onScreenRecordingStateChanged:", _fmtErr(e));
      this._screenRecordingStateListener = null;
      return false;
    }
  }

  offScreenRecordingStateChanged() {
    if (typeof _api.offScreenRecordingStateChanged !== "function" || !this._screenRecordingStateListener) return false;
    try {
      _api.offScreenRecordingStateChanged(this._screenRecordingStateListener);
      this._screenRecordingStateListener = null;
      return true;
    } catch (e) {
      console.warn("[SDK] offScreenRecordingStateChanged:", _fmtErr(e));
      return false;
    }
  }

  setVisualEffectOnCapture(visualEffect, callback) {
    const effect = visualEffect === "hidden" ? "hidden" : (visualEffect === "none" ? "none" : "");
    if (!effect) {
      callback(visualEffect || "", false, "Invalid visualEffect. Use 'none' or 'hidden'.");
      return;
    }
    if (typeof _api.setVisualEffectOnCapture !== "function") {
      callback(effect, false, _unsupported("setVisualEffectOnCapture"));
      return;
    }
    try {
      _api.setVisualEffectOnCapture({
        visualEffect: effect,
        success: () => callback(effect, true, ""),
        fail: (err) => callback(effect, false, _fmtErr(err)),
      });
    } catch (e) {
      callback(effect, false, _fmtErr(e));
    }
  }

  // ── System Info ────────────────────────────────────────────────

  getSystemInfo() {
    try { return JSON.stringify(_getSystemInfoModern()); }
    catch (_) { return "{}"; }
  }

  getLaunchOptions() {
    try { return JSON.stringify(_api.getLaunchOptionsSync()); }
    catch (_) { return "{}"; }
  }

  getWindowInfo() {
    try {
      // getWindowInfo is the modern dedicated API; fall back to the composed
      // info object so older base libraries still get something usable.
      const fn = _api.getWindowInfo;
      return JSON.stringify(fn ? fn.call(_api) : _getSystemInfoModern());
    } catch (_) { return "{}"; }
  }

  getMenuButtonRect() {
    try { return JSON.stringify(_api.getMenuButtonBoundingClientRect()); }
    catch (_) { return "{}"; }
  }

  // ── Lifecycle ──────────────────────────────────────────────────

  onAppShow(callback) {
    if (typeof _api.onShow !== "function") return false;
    _api.onShow((res) => callback(JSON.stringify(res || {})));
    return true;
  }

  onAppHide(callback) {
    if (typeof _api.onHide !== "function") return false;
    _api.onHide(() => callback(""));
    return true;
  }

  onAppError(callback) {
    if (typeof _api.onError !== "function") return false;
    _api.onError((msg) => callback(typeof msg === "string" ? msg : JSON.stringify(msg)));
    return true;
  }

  // ── Clipboard ──────────────────────────────────────────────────

  setClipboard(data) {
    _api.setClipboardData({ data: data || "" });
  }

  getClipboard(callback) {
    _api.getClipboardData({
      success: (res) => callback(res.data || "", ""),
      fail: (err) => callback("", _fmtErr(err)),
    });
  }

  // ── Screen ─────────────────────────────────────────────────────

  setKeepScreenOn(keepOn) {
    _api.setKeepScreenOn({ keepScreenOn: !!keepOn });
  }

  // ── Toast / Modal (platform native) ────────────────────────────

  showToast(title, icon, duration) {
    _api.showToast({ title: title || "", icon: icon || "none", duration: duration || 1500 });
  }

  showModal(title, content, callback) {
    if (typeof _api.showModal !== "function") {
      callback(false, false, _unsupported("showModal"));
      return;
    }
    try {
      _api.showModal({
        title: title || "",
        content: content || "",
        success: (res) => callback(!!res.confirm, !!res.cancel, ""),
        fail: (err) => callback(false, false, _fmtErr(err)),
      });
    } catch (e) {
      callback(false, false, _fmtErr(e));
    }
  }

  showLoading(title) { _api.showLoading({ title: title || "", mask: true }); }
  hideLoading() { _api.hideLoading({}); }

  // ── File system bridge ─────────────────────────────────────────

  async _persistentDigest(bytes, yieldBytes = _SHA256_CHUNK_BYTES, yieldMs = 4) {
    // A content digest catches same-size edits and writes that share an mtime.
    // Share a 64 KiB / 4 ms yield budget during live gameplay, or a coarser
    // budget during pre-start boot restore to avoid host 4 ms timer clamps.
    // This does not depend on workers or crypto.subtle in the mini-game host.
    const state = new Int32Array([
      0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
    ]);
    const words = new Int32Array(64);
    const budget = this._persistentHashBudget
      || (this._persistentHashBudget = { bytes: 0, started: Date.now() });
    const length = bytes.byteLength;
    const fullEnd = length - (length % 64);
    const chunkStep = Math.max(64, yieldBytes - (yieldBytes % 64));
    let offset = 0;
    do {
      const end = Math.min(offset + chunkStep, fullEnd);
      _sha256Blocks(state, words, bytes, offset, end);
      let processed = end - offset;
      offset = end;
      if (offset === fullEnd) {
        const tail = _sha256Tail(bytes, offset);
        _sha256Blocks(state, words, tail, 0, tail.length);
        processed += tail.length;
      }
      budget.bytes += processed;
      if (budget.bytes >= yieldBytes || Date.now() - budget.started >= yieldMs) {
        budget.bytes = 0;
        await new Promise((resolve) => setTimeout(resolve, 0));
        budget.started = Date.now();
      }
    } while (offset < fullEnd);
    return Array.from(state, (value) => (value >>> 0).toString(16).padStart(8, "0")).join("");
  }

  async syncPersistentFiles(roots, visitFiles, dirtyMeta = null) {
    const paths = [...new Set(roots.map(_normalizeVirtualPath))];
    const rootsKey = paths.join("\0");
    const uncertain = this._persistentUncertainPaths || (this._persistentUncertainPaths = new Set());
    // Fast O(1) idle skip when real Emscripten FS dirty-tracking reports zero
    // mutations since the last completed sync for the same roots.
    if (
      dirtyMeta
      && dirtyMeta.tracked === true
      && uncertain.size === 0
      && this._persistentSyncedRootsKey === rootsKey
      && this._persistentSyncedGen === dirtyMeta.generation
    ) {
      return;
    }
    const startGen = dirtyMeta && dirtyMeta.tracked === true ? dirtyMeta.generation : null;
    let missing = await this._syncPersistentSnapshot(roots, visitFiles, dirtyMeta);
    // A save can rename a file after the walk and before its lazy read. Retry
    // with fresh names so even a final onHide flush can pick up the destination.
    if (missing) missing = await this._syncPersistentSnapshot(roots, visitFiles, null);
    if (missing) throw new Error(`Persistent file disappeared during sync: ${missing}`);
    if (startGen !== null) {
      this._persistentSyncedGen = startGen;
      this._persistentSyncedRootsKey = rootsKey;
    }
  }

  async _syncPersistentSnapshot(roots, visitFiles, dirtyMeta = null) {
    const { fs, userDataPath } = this._persistentHost("Persistent sync", "write");
    const paths = [...new Set(roots.map(_normalizeVirtualPath))];
    if (paths.length === 0 || typeof visitFiles !== "function") {
      throw new Error("Persistent sync requires roots and a synchronous FS visitor");
    }
    const rootsKey = paths.join("\0");
    // Reset per-sync hash yield timer so small edits do not immediately yield
    // because more than 4 ms elapsed since the previous 5-second tick.
    this._persistentHashBudget = { bytes: 0, started: Date.now() };
    const contains = (path) => paths.some((root) => root === "/" || path === root || path.startsWith(`${root}/`));
    const baseline = this._persistentManifest || (this._persistentManifest = new Map());
    const managedDirectories = this._persistentDirectories || (this._persistentDirectories = new Set());
    const uncertain = this._persistentUncertainPaths || (this._persistentUncertainPaths = new Set());
    const syncedGen = this._persistentSyncedGen;
    const canFilterUnchanged = !!(
      dirtyMeta
      && dirtyMeta.tracked === true
      && typeof syncedGen === "number"
      && this._persistentSyncedRootsKey === rootsKey
      && dirtyMeta.fullRescanGen <= syncedGen
      && dirtyMeta.dirtyGenByPath
      && typeof dirtyMeta.dirtyGenByPath.get === "function"
    );
    const snapshot = new Map();
    const directories = new Set();
    // Snapshot names, not file contents. Each lazy reader supplies independent
    // bytes, so hashing/writing only retains one file at a time.
    visitFiles((path, readFile) => {
      const virtualPath = _normalizeVirtualPath(path);
      if (!contains(virtualPath)) throw new Error(`Persistent path is outside its roots: ${virtualPath}`);
      if (readFile === null) {
        directories.add(virtualPath);
        return;
      }
      if (typeof readFile !== "function") throw new Error(`Invalid persistent file reader: ${virtualPath}`);
      snapshot.set(virtualPath, readFile);
    });
    // Never enumerate the host directory for deletion: only files restored or
    // written by this session are managed. Unrelated host files are preserved.
    const staleFiles = [...new Set([...baseline.keys(), ...uncertain])]
      .filter((path) => contains(path) && !snapshot.has(path));
    const staleDirectories = [...managedDirectories]
      .filter((path) => contains(path) && !paths.includes(path) && !directories.has(path))
      .sort((a, b) => b.length - a.length);
    const hostStat = async (path) => {
      try {
        const result = await this._stat(fs, `${userDataPath}${path}`);
        return result.stats || result.stat || result;
      } catch (error) {
        if (!_isMissingHostPath(error)) throw error;
        return null;
      }
    };
    // Type changes cannot preserve the old save without a host transaction.
    // Reject them before writing or deleting anything, rather than removing
    // the last good copy to make room for a file/directory replacement.
    for (const path of directories) {
      if (managedDirectories.has(path)) continue;
      const stats = await hostStat(path);
      if (stats && (typeof stats.isDirectory !== "function" || !stats.isDirectory())) {
        throw new Error(`Persistent directory conflicts with a host file: ${path}`);
      }
    }
    for (const path of snapshot.keys()) {
      if (baseline.has(path)) continue;
      const stats = await hostStat(path);
      if (stats && typeof stats.isDirectory === "function" && stats.isDirectory()) {
        throw new Error(`Persistent file conflicts with a host directory: ${path}`);
      }
    }
    const removeFile = async (path) => {
      try {
        await _fsCall(fs, "unlink", { filePath: `${userDataPath}${path}` });
      } catch (error) {
        if (!_isMissingHostPath(error)) throw error;
      }
      baseline.delete(path);
      uncertain.delete(path);
    };
    const removeDirectory = async (path) => {
      try {
        await _fsCall(fs, "rmdir", { dirPath: `${userDataPath}${path}`, recursive: false });
      } catch (error) {
        // An untracked host file may keep an old directory nonempty. Retain it
        // without recursive removal; a conflicting new file will fail clearly.
        if (/ENOTEMPTY|(?:directory |folder )?not empty/i.test(error.message)) return;
        if (!_isMissingHostPath(error)) throw error;
      }
      managedDirectories.delete(path);
    };
    for (const path of [...directories].sort((a, b) => a.length - b.length)) {
      if (managedDirectories.has(path)) continue;
      await this._ensureDir(fs, `${userDataPath}${path}`);
      managedDirectories.add(path);
    }
    for (const [path, readFile] of snapshot) {
      if (
        canFilterUnchanged
        && baseline.has(path)
        && !uncertain.has(path)
        && (dirtyMeta.dirtyGenByPath.get(path) || 0) <= syncedGen
      ) {
        continue;
      }
      let data;
      try {
        data = readFile();
      } catch (error) {
        // Emscripten FS.ErrnoError(44) is ENOENT. Defer deletions until a fresh
        // walk finds the replacement, or confirms the file was removed.
        if (error && error.errno === 44) return path;
        throw error;
      }
      const bytes = _arrayBufferBytes(data);
      if (!bytes) throw new Error(`Invalid persistent file: ${path}`);
      const digest = await this._persistentDigest(bytes);
      if (baseline.get(path) === digest && !uncertain.has(path)) continue;
      // A failed host write may have partially changed the file. Keep it dirty
      // even if the game subsequently restores its old contents or deletes it.
      uncertain.add(path);
      await this.writeFile(path, bytes);
      baseline.set(path, digest);
      uncertain.delete(path);
    }
    // Do not delete the source of a rename if writing its replacement failed.
    // Each successful file advances its baseline, so a partial batch retries
    // unfinished work without rewriting files already persisted successfully.
    for (const path of staleFiles) {
      await removeFile(path);
    }
    for (const path of staleDirectories) {
      await removeDirectory(path);
    }
  }

  _persistentHost(operation, access = "read") {
    if (access === "write" && _isBlockedTikTokPersistentWrite()) {
      throw new Error(TIKTOK_PERSISTENT_WRITE_ERROR);
    }
    if (!_api.env || !_api.env.USER_DATA_PATH) {
      throw new Error(`${operation} requires env.USER_DATA_PATH`);
    }
    if (typeof _api.getFileSystemManager !== "function") {
      throw new Error(`${operation} requires getFileSystemManager()`);
    }
    const fs = PlatformRuntime.getFileSystemManager();
    if (!fs) throw new Error(`${operation}: getFileSystemManager() returned no FileSystemManager`);
    return {
      fs,
      userDataPath: String(_api.env.USER_DATA_PATH).replace(/\/$/, ""),
    };
  }

  async writeFile(path, array) {
    const virtualPath = _normalizeVirtualPath(path);
    const bytes = _arrayBufferBytes(array);
    if (!bytes) throw new Error(`writeFile requires binary data for ${virtualPath}`);
    const { fs, userDataPath } = this._persistentHost("writeFile", "write");
    const idx = virtualPath.lastIndexOf("/");
    const dir = idx > 0 ? virtualPath.slice(0, idx) : "/";
    const managedDirectories = this._persistentDirectories;
    if (!managedDirectories || !managedDirectories.has(dir)) {
      await this._ensureDir(fs, `${userDataPath}${dir}`);
    }
    const filePath = `${userDataPath}${virtualPath}`;
    const data = (bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength)
      ? bytes.buffer
      : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);

    // Some WeChat hosts reject zero-length writeFile data. Opening with w+
    // creates or truncates an empty file without sending a write request.
    const truncateWithOpen = data.byteLength === 0
      && typeof fs.open === "function" && typeof fs.close === "function";
    if (typeof fs.writeFile === "function" && !truncateWithOpen) {
      await _fsCall(fs, "writeFile", { filePath, data });
      return true;
    }

    const opened = await _fsCall(fs, "open", { filePath, flag: "w+" });
    if (opened.fd === undefined || opened.fd === null) {
      throw new Error(`FileSystemManager.open returned no fd for ${virtualPath}`);
    }
    try {
      if (data.byteLength > 0) await _fsCall(fs, "write", { fd: opened.fd, data });
    } finally {
      await _fsCall(fs, "close", { fd: opened.fd });
    }
    return true;
  }

  // Real-device WeChat clients do not always honor "no encoding means
  // ArrayBuffer": empty files can come back as "" and some files as text.
  // Returns the file bytes, or null (with a diagnostic warning) when the host
  // gives nothing trustworthy, so restore can skip the file instead of failing.
  async _readPersistentFile(fs, platformPath, virtualPath, statSize) {
    const size = Number(statSize);
    const expected = Number.isFinite(size) && size >= 0 ? size : null;
    if (expected === 0) return new Uint8Array(0);

    let first;
    let firstError = null;
    try {
      first = await _fsCall(fs, "readFile", { filePath: platformPath });
    } catch (error) {
      firstError = error;
    }
    const raw = first && first.data;
    const bytes = _arrayBufferBytes(raw);
    if (bytes && (expected === null || bytes.byteLength === expected)) return bytes;
    if (expected === null && raw === "") return new Uint8Array(0);

    // base64 is unambiguous on every host, unlike a text decode of binary data.
    let retryError = null;
    try {
      const retry = await _fsCall(fs, "readFile", { filePath: platformPath, encoding: "base64" });
      const decoded = _base64ToBytes(retry && retry.data);
      if (decoded && (expected === null || decoded.byteLength === expected)) return decoded;
    } catch (error) {
      retryError = error;
    }

    const kind = raw === null ? "null" : typeof raw;
    const length = raw && typeof raw.byteLength === "number" ? raw.byteLength
      : typeof raw === "string" ? raw.length : "n/a";
    console.warn(
      `[SDK] Skipping unreadable persistent file ${virtualPath}: readFile returned ${kind}`
      + ` (length ${length}, stat size ${expected === null ? "unknown" : expected})`
      + (firstError ? `; error: ${_fmtErr(firstError)}` : "")
      + (retryError ? `; base64 retry error: ${_fmtErr(retryError)}` : ""),
    );
    return null;
  }

  async preloadPersistentPaths(paths = ["/userfs"]) {
    const persistentPaths = [...new Set((paths || []).map(_normalizeVirtualPath))];
    if (persistentPaths.length === 0) {
      throw new Error("Persistent restore requires at least one path");
    }
    const { fs, userDataPath } = this._persistentHost("Persistent restore");
    this._persistentHashBudget = { bytes: 0, started: Date.now() };
    const directories = [];
    const files = [];
    const CONCURRENCY = 6;

    const scanDir = async (root) => {
      const platformRoot = `${userDataPath}${root}`;
      if (_isBlockedTikTokPersistentWrite()) {
        try {
          await _fsCall(fs, "access", { path: platformRoot });
        } catch (error) {
          if (_isMissingHostPath(error)) return;
          throw error;
        }
      } else {
        await this._accessOrMkdir(fs, platformRoot);
      }
      directories.push(root);
      const result = await _fsCall(fs, "readdir", { dirPath: platformRoot });
      const names = Array.isArray(result.files)
        ? result.files.filter((name) => name !== "." && name !== "..")
        : [];
      if (names.length === 0) return;

      const subdirs = [];
      for (let i = 0; i < names.length; i += CONCURRENCY) {
        const batch = names.slice(i, i + CONCURRENCY);
        await Promise.all(batch.map(async (name) => {
          const child = _normalizeVirtualPath(`${root}/${name}`);
          const platformPath = `${userDataPath}${child}`;
          const statResult = await this._stat(fs, platformPath);
          const stats = statResult.stats || statResult.stat || statResult;
          if (stats && typeof stats.isDirectory === "function" && stats.isDirectory()) {
            subdirs.push(child);
          } else if (stats && typeof stats.isFile === "function" && stats.isFile()) {
            const bytes = await this._readPersistentFile(fs, platformPath, child, stats.size);
            // One unreadable save must not stop the game from booting (#13).
            // Skipped files stay out of the sync baseline, so writeback never
            // deletes them; a later save to the same path replaces them.
            if (!bytes) return;
            const digest = _isBlockedTikTokPersistentWrite()
              ? ""
              : await this._persistentDigest(bytes, 1024 * 1024, 16);
            files.push({ path: child, bytes, digest });
          } else {
            throw new Error(`FileSystemManager.stat returned an unknown entry type for ${child}`);
          }
        }));
      }
      for (const subdir of subdirs) {
        await scanDir(subdir);
      }
    };

    for (const root of persistentPaths) {
      await scanDir(root);
    }
    return { paths: persistentPaths, directories, files };
  }

  async applyPreloadedPersistentPaths(preloaded) {
    if (!this.engine || typeof this.engine.copyToFS !== "function") {
      throw new Error("Persistent restore requires an initialized Engine with copyToFS()");
    }
    const ensureDirectory = typeof this.engine.ensureFSDirectory === "function"
      ? this.engine.ensureFSDirectory.bind(this.engine)
      : this.engine.rtenv && typeof this.engine.rtenv.ensureFSDirectory === "function"
        ? this.engine.rtenv.ensureFSDirectory.bind(this.engine.rtenv)
        : null;
    if (!ensureDirectory) {
      throw new Error("Persistent restore requires Engine.ensureFSDirectory()");
    }
    const persistentPaths = preloaded.paths.slice();
    this._persistentPaths = persistentPaths;
    const managedDirectories = this._persistentDirectories || (this._persistentDirectories = new Set());
    const baseline = this._persistentManifest || (this._persistentManifest = new Map());
    const rootSet = new Set(persistentPaths);
    for (const root of persistentPaths) {
      await Promise.resolve(ensureDirectory(root));
    }
    let entries = 0;
    const dirsSorted = preloaded.directories.slice().sort((a, b) => a.length - b.length);
    for (const dir of dirsSorted) {
      if (!rootSet.has(dir)) {
        await Promise.resolve(ensureDirectory(dir));
        entries += 1;
      }
      managedDirectories.add(dir);
    }
    for (const item of preloaded.files) {
      this.engine.copyToFS(item.path, item.bytes);
      baseline.set(item.path, item.digest);
      if (this._persistentUncertainPaths) this._persistentUncertainPaths.delete(item.path);
      entries += 1;
    }
    // Synchronize the dirty-tracker baseline so restored files do not trigger
    // an unnecessary full scan on the first 5-second tick.
    const rtenv = this.engine.rtenv;
    const getDirtyGen = (rtenv && typeof rtenv.getPersistentDirtyGeneration === "function")
      ? () => rtenv.getPersistentDirtyGeneration()
      : (typeof this.engine.getPersistentDirtyGeneration === "function"
        ? () => this.engine.getPersistentDirtyGeneration()
        : null);
    if (getDirtyGen) {
      this._persistentSyncedGen = getDirtyGen();
      this._persistentSyncedRootsKey = persistentPaths.join("\0");
    }
    return { method: "copyToFS", paths: persistentPaths, entries };
  }

  async restorePersistentPaths(paths = ["/userfs"]) {
    if (!this.engine || typeof this.engine.copyToFS !== "function") {
      throw new Error("Persistent restore requires an initialized Engine with copyToFS()");
    }
    const preloaded = await this.preloadPersistentPaths(paths);
    return this.applyPreloadedPersistentPaths(preloaded);
  }

  async copyLocalToFS(path) {
    const preloaded = await this.preloadPersistentPaths([path]);
    const result = await this.applyPreloadedPersistentPaths(preloaded);
    return result.entries;
  }

  syncfs(onSuccess, onError) {
    const paths = this._persistentPaths && this._persistentPaths.length > 0
      ? this._persistentPaths.slice()
      : ["/userfs"];
    const operation = _isBlockedTikTokPersistentWrite()
      ? Promise.reject(new Error(TIKTOK_PERSISTENT_WRITE_ERROR))
      : !this.engine || typeof this.engine.copyFSToAdapter !== "function"
        ? Promise.reject(new Error("Persistent sync unavailable: Engine.copyFSToAdapter() is missing"))
        : (this._persistentSyncTail || Promise.resolve())
          .catch(() => {})
          .then(() => this.engine.copyFSToAdapter(this, paths));
    // Queue complete snapshots, including calls made while a previous write is
    // pending. A failed operation must not poison later retries.
    this._persistentSyncTail = operation;

    return operation
      .then(() => {
        if (onSuccess) onSuccess();
        return true;
      })
      .catch((err) => {
        const error = err instanceof Error ? err : new Error(_fmtErr(err));
        if (onError) {
          onError(error);
          return false;
        }
        throw error;
      });
  }

  downloadSubpacks(onSuccess, onError) {
    return new Promise((resolve, reject) => {
      if (!this.engine || typeof this.engine.copyToFS !== "function") {
        throw new Error("downloadSubpacks requires an initialized Engine with copyToFS()");
      }
      _api.loadSubpackage({ name: "subpacks", success: () => resolve(), fail: reject });
    }).then(() => {
      const fs = _api.getFileSystemManager();
      return new Promise((resolve, reject) => {
        fs.readdir({ dirPath: "subpacks", success: res => resolve(res.files), fail: reject });
      });
    }).then(files => {
      const fs = _api.getFileSystemManager();
      return Promise.all(files.filter(f => !f.endsWith(".js")).map(f =>
        new Promise((resolve, reject) => {
          fs.readFile({ filePath: `subpacks/${f}`, success: res => resolve({ name: f, data: res.data }), fail: reject });
        })
      ));
    }).then(values => {
      values.forEach(v => this.engine.copyToFS(`subpacks/${v.name}`, v.data));
      if (onSuccess) onSuccess();
    }).catch(reason => { if (onError) onError(reason.errMsg || reason); });
  }

  downloadCDNSubpacks(url, onSuccess, onError) {
    return new Promise((resolve, reject) => {
      if (!this.engine || typeof this.engine.copyToFS !== "function") {
        throw new Error("downloadCDNSubpacks requires an initialized Engine with copyToFS()");
      }
      // Query strings and fragments are cache busters, not part of the pack name.
      const filename = String(url || "").split(/[?#]/)[0].split("/").pop();
      if (!filename) throw new Error(`downloadCDNSubpacks cannot derive a file name from: ${url}`);
      _api.request({
        url,
        responseType: "arraybuffer",
        method: "GET",
        success: (res) => {
          // Hosts report HTTP errors through success; never install an error
          // page or an empty body as a resource pack.
          const status = Number(res && res.statusCode);
          if (!(status >= 200 && status < 300)) {
            reject(new Error(`downloadCDNSubpacks HTTP ${res && res.statusCode} for ${url}`));
            return;
          }
          const bytes = _arrayBufferBytes(res.data);
          if (!bytes || bytes.byteLength === 0) {
            reject(new Error(`downloadCDNSubpacks received no binary data for ${url}`));
            return;
          }
          resolve({ filename, bytes });
        },
        fail: reject,
      });
    }).then(({ filename, bytes }) => {
      this.engine.copyToFS(`subpacks/${filename}`, bytes);
      if (onSuccess) onSuccess();
    }).catch(reason => { if (onError) onError(reason); });
  }

  _ensureDir(fs, dirPath) {
    return this._accessOrMkdir(fs, dirPath);
  }

  async _stat(fs, path) {
    const primaryKey = this._statParamKey || "path";
    const fallbackKey = primaryKey === "path" ? "filePath" : "path";
    try {
      const res = await _fsCall(fs, "stat", { [primaryKey]: path });
      this._statParamKey = primaryKey;
      return res;
    } catch (primaryError) {
      if (_isMissingHostPath(primaryError)) throw primaryError;
      try {
        // Older ByteDance host versions used `filePath` while current
        // TTMinis documentation uses `path` and returns `stats`.
        const res = await _fsCall(fs, "stat", { [fallbackKey]: path });
        this._statParamKey = fallbackKey;
        return res;
      } catch (_) {
        throw primaryError;
      }
    }
  }

  async _accessOrMkdir(fs, dirPath) {
    try {
      await _fsCall(fs, "access", { path: dirPath });
    } catch (_) {
      await _fsCall(fs, "mkdir", { dirPath, recursive: true });
    }
  }
}

export { BRIDGE_ABI_VERSION, BRIDGE_BRAND, BRIDGE_GLOBAL_NAME, GodotSDK };
