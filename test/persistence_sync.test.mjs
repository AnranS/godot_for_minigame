import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import vm from "node:vm";

const projectRoot = path.resolve(import.meta.dirname, "..");
const commonRoot = path.join(projectRoot, "addons/godot_mini_game/templates/common");
const exporter = fs.readFileSync(path.join(projectRoot, "addons/godot_mini_game/exporter.gd"), "utf8");
// Execute exactly the JavaScript injected by the exporter, not a handwritten
// approximation of copyFSToAdapter. Keep the GDScript string JSON-compatible.
const patchLine = exporter.split("\n").find((line) => line.includes("var _module_copy_patch := "));
const copyPatch = JSON.parse(patchLine.split(" := ")[1]);
const moduleUrl = (source) => `data:text/javascript;charset=utf-8,${encodeURIComponent(source)}#${Math.random()}`;
const hostPath = (virtualPath) => `/host-data${virtualPath}`;
const isMissing = (target) => Object.assign(new Error(`ENOENT: ${target}`), { errno: 44 });

function put(tree, target, data) {
  const parent = path.posix.dirname(target);
  if (parent !== target && !tree.has(parent)) put(tree, parent, null);
  tree.set(target, data === null ? null : new Uint8Array(data).slice());
}

function children(tree, target) {
  if (!tree.has(target)) throw isMissing(target);
  if (tree.get(target) !== null) throw new Error(`ENOTDIR: ${target}`);
  const prefix = target === "/" ? "/" : `${target}/`;
  return [...tree.keys()].filter((key) => key.startsWith(prefix) && key !== target)
    .map((key) => key.slice(prefix.length)).filter((name) => !name.includes("/"));
}

async function fixture({ host = new Map(), platform = "wechat" } = {}) {
  for (const name of ["wx", "tt", "TTMinis", "GameGlobal", "PlatformRuntime", "__godotMiniGamePlatformRuntime"]) {
    delete globalThis[name];
  }
  if (!host.has("/host-data")) put(host, "/host-data", null);
  const virtual = new Map();
  put(virtual, "/userfs", null);
  const calls = { writes: [], mkdirs: [], unlinks: [], rmdirs: [], reads: 0, manager: 0 };
  const control = {};
  const complete = (options, action) => {
    try { options.success(action() || {}); } catch (error) { options.fail(error); }
  };
  const manager = {
    access(options) {
      complete(options, () => { if (!host.has(options.path)) throw isMissing(options.path); });
    },
    mkdir(options) {
      calls.mkdirs.push(options.dirPath);
      complete(options, () => {
        let current = "";
        for (const part of options.dirPath.split("/").filter(Boolean)) {
          current += `/${part}`;
          if (host.has(current) && host.get(current) !== null) throw new Error(`ENOTDIR: ${current}`);
          if (!host.has(current)) host.set(current, null);
        }
      });
    },
    readdir(options) { complete(options, () => ({ files: children(host, options.dirPath) })); },
    stat(options) {
      complete(options, () => {
        const target = options.path || options.filePath;
        if (control.stat) control.stat(target);
        if (!host.has(target)) throw isMissing(target);
        const directory = host.get(target) === null;
        return {
          stats: {
            isDirectory: () => directory,
            isFile: () => !directory,
            size: directory ? 0 : host.get(target).byteLength,
          },
        };
      });
    },
    readFile(options) {
      complete(options, () => {
        if (!host.has(options.filePath)) throw isMissing(options.filePath);
        return { data: host.get(options.filePath).slice().buffer };
      });
    },
    writeFile(options) {
      calls.writes.push(options.filePath);
      const commit = () => complete(options, () => {
        const parent = path.posix.dirname(options.filePath);
        if (!host.has(parent) || host.get(parent) !== null) throw new Error(`ENOTDIR: ${parent}`);
        if (host.has(options.filePath) && host.get(options.filePath) === null) throw new Error(`EISDIR: ${options.filePath}`);
        host.set(options.filePath, new Uint8Array(options.data).slice());
      });
      if (control.write) control.write(options, commit);
      else commit();
    },
    unlink(options) {
      calls.unlinks.push(options.filePath);
      if (control.unlink) return control.unlink(options);
      complete(options, () => {
        if (!host.has(options.filePath)) throw isMissing(options.filePath);
        if (host.get(options.filePath) === null) throw new Error(`EISDIR: ${options.filePath}`);
        host.delete(options.filePath);
      });
    },
    rmdir(options) {
      calls.rmdirs.push(options.dirPath);
      assert.equal(options.recursive, false, "never recursively delete untracked host files");
      complete(options, () => {
        if (children(host, options.dirPath).length) throw new Error(`ENOTEMPTY: ${options.dirPath}`);
        host.delete(options.dirPath);
      });
    },
  };
  const api = { env: { USER_DATA_PATH: "/host-data" }, getFileSystemManager() { calls.manager++; return manager; } };
  if (platform === "tiktok") globalThis.TTMinis = { game: api };
  else if (platform === "douyin") globalThis.tt = api;
  else globalThis.wx = api;
  const runtimeUrl = moduleUrl(fs.readFileSync(path.join(commonRoot, "js/platform_runtime.js"), "utf8"));
  const sdkSource = fs.readFileSync(path.join(commonRoot, "js/libs/sdk.js"), "utf8")
    .replace('"../platform_runtime"', JSON.stringify(runtimeUrl));
  const { GodotSDK } = await import(moduleUrl(sdkSource));
  const sdk = new GodotSDK();
  const Module = {};
  vm.runInNewContext(copyPatch, {
    Module,
    GodotFS: { ENOENT: 44, _mount_points: ["/userfs"] },
    FS: {
      readdir(target) { return [".", "..", ...children(virtual, target)]; },
      stat(target) { return { mode: virtual.get(target) === null ? "dir" : "file" }; },
      isDir: (mode) => mode === "dir",
      isFile: (mode) => mode === "file",
      readFile(target) {
        calls.reads++;
        if (!virtual.has(target)) throw isMissing(target);
        return virtual.get(target).slice();
      },
    },
  });
  sdk.set_engine({
    ensureFSDirectory(target) { put(virtual, target, null); },
    copyToFS(target, bytes) {
      assert.equal(virtual.get(path.posix.dirname(target)), null, `missing restore directory for ${target}`);
      put(virtual, target, bytes);
    },
    copyFSToAdapter: (adapter, roots) => Module.copyFSToAdapter(adapter, roots),
  });
  return { sdk, host, virtual, calls, control, manager };
}

async function testDigestMatchesSha256() {
  const { sdk } = await fixture();
  // Includes sizes around the 64 KiB hashing chunk and its padded tail.
  for (const size of [
    0, 1, 55, 56, 63, 64, 65, 127, 128, 129, 4096,
    65535, 65536, 65537, 65536 + 55, 65536 + 56, 131072 + 63, 1024 * 1024,
  ]) {
    const storage = new Uint8Array(size + 11);
    for (let i = 0; i < storage.length; i++) storage[i] = (i * 73 + (i >>> 8)) & 255;
    const bytes = storage.subarray(7, 7 + size);
    assert.equal(await sdk._persistentDigest(bytes), createHash("sha256").update(bytes).digest("hex"), `SHA-256 size ${size} with offset`);
  }
}

async function testUnchangedEditsDeletesAndRestart() {
  const f = await fixture();
  put(f.host, hostPath("/userfs/saves/slot.save"), [1, 2, 3]);
  put(f.host, hostPath("/userfs/empty"), null);
  await f.sdk.restorePersistentPaths();
  await f.sdk.syncfs();
  await f.sdk.syncfs();
  assert.equal(f.calls.writes.length, 0, "restore establishes a baseline, unchanged saves need no writes");
  put(f.virtual, "/userfs/saves/slot.save", [1, 9, 3]);
  await f.sdk.syncfs();
  assert.deepEqual([...f.host.get(hostPath("/userfs/saves/slot.save"))], [1, 9, 3], "same-size content edits must persist");
  await f.sdk.syncfs();
  assert.equal(f.calls.writes.length, 1);
  put(f.host, hostPath("/userfs/foreign.bin"), [77]);
  put(f.host, "/host-data/other-sdk/cache.bin", [88]);
  f.virtual.delete("/userfs/saves/slot.save");
  f.virtual.delete("/userfs/saves");
  f.virtual.delete("/userfs/empty");
  await f.sdk.syncfs();
  assert.equal(f.host.has(hostPath("/userfs/saves/slot.save")), false);
  assert.equal(f.host.has(hostPath("/userfs/saves")), false);
  assert.equal(f.host.has(hostPath("/userfs/empty")), false);
  assert.deepEqual([...f.host.get(hostPath("/userfs/foreign.bin"))], [77]);
  assert.deepEqual([...f.host.get("/host-data/other-sdk/cache.bin")], [88]);
  const restarted = await fixture({ host: f.host });
  await restarted.sdk.restorePersistentPaths();
  assert.equal(restarted.virtual.has("/userfs/saves/slot.save"), false, "deleted files must not resurrect");
  assert.equal(restarted.virtual.has("/userfs/saves"), false, "deleted empty directories must not resurrect");
}

async function testPartialWriteRetryAndRollback() {
  const f = await fixture();
  put(f.host, hostPath("/userfs/slot.save"), [1, 2]);
  await f.sdk.restorePersistentPaths();
  put(f.virtual, "/userfs/slot.save", [3, 4]);
  f.control.write = (options) => {
    f.host.set(options.filePath, new Uint8Array([3]));
    options.fail(new Error("disk full after partial write"));
  };
  await assert.rejects(f.sdk.syncfs(), /disk full/);
  put(f.virtual, "/userfs/slot.save", [1, 2]);
  delete f.control.write;
  await f.sdk.syncfs();
  assert.deepEqual([...f.host.get(hostPath("/userfs/slot.save"))], [1, 2], "rollback to the old digest still retries a partial write");
  assert.equal(f.calls.writes.length, 2);
  put(f.virtual, "/userfs/new.save", [5]);
  f.control.write = (options) => {
    f.host.set(options.filePath, new Uint8Array([5]));
    options.fail(new Error("partial new file"));
  };
  await assert.rejects(f.sdk.syncfs(), /partial new file/);
  f.virtual.delete("/userfs/new.save");
  delete f.control.write;
  await f.sdk.syncfs();
  assert.equal(f.host.has(hostPath("/userfs/new.save")), false, "an unsuccessfully written new file is also managed for cleanup");
}

async function testCompletedWritesAndFailedDeletesKeepTheirState() {
  const f = await fixture();
  await f.sdk.restorePersistentPaths();
  put(f.virtual, "/userfs/a.save", [1]);
  put(f.virtual, "/userfs/b.save", [2]);
  f.control.write = (options, commit) => options.filePath.endsWith("b.save")
    ? options.fail(new Error("retry b")) : commit();
  await assert.rejects(f.sdk.syncfs(), /retry b/);
  delete f.control.write;
  await f.sdk.syncfs();
  assert.equal(f.calls.writes.filter((p) => p.endsWith("a.save")).length, 1, "successful files in a partial batch stay synchronized");
  assert.equal(f.calls.writes.filter((p) => p.endsWith("b.save")).length, 2);
  f.virtual.delete("/userfs/a.save");
  f.control.unlink = (options) => options.fail(new Error("delete denied"));
  await assert.rejects(f.sdk.syncfs(), /delete denied/);
  assert.equal(f.host.has(hostPath("/userfs/a.save")), true);
  delete f.control.unlink;
  await f.sdk.syncfs();
  assert.equal(f.host.has(hostPath("/userfs/a.save")), false, "failed deletes remain pending for retry");
  f.virtual.delete("/userfs/b.save");
  f.host.delete(hostPath("/userfs/b.save"));
  await f.sdk.syncfs();
  assert.equal(f.sdk._persistentManifest.has("/userfs/b.save"), false, "an already removed host file completes idempotently");
}

async function testConcurrentSyncSeesChangesAfterInflightSnapshot() {
  const f = await fixture();
  await f.sdk.restorePersistentPaths();
  put(f.virtual, "/userfs/slot.save", [1, 2]);
  let release;
  f.control.write = (_options, commit) => { release = commit; };
  const first = f.sdk.syncfs();
  while (!release) await new Promise((resolve) => setImmediate(resolve));
  put(f.virtual, "/userfs/slot.save", [3, 4]);
  const second = f.sdk.syncfs();
  await Promise.resolve();
  assert.equal(f.calls.writes.length, 1, "host writes never overlap");
  delete f.control.write;
  release();
  await Promise.all([first, second]);
  assert.deepEqual([...f.host.get(hostPath("/userfs/slot.save"))], [3, 4], "queued sync snapshots the latest game state");
  assert.equal(f.calls.writes.length, 2);
  await f.sdk.syncfs();
  assert.equal(f.calls.writes.length, 2);

  release = null;
  put(f.virtual, "/userfs/slot.save", [5, 6]);
  f.control.write = (_options, commit) => { release = commit; };
  const writing = f.sdk.syncfs();
  while (!release) await new Promise((resolve) => setImmediate(resolve));
  f.virtual.delete("/userfs/slot.save");
  const deleting = f.sdk.syncfs();
  delete f.control.write;
  release();
  await Promise.all([writing, deleting]);
  assert.equal(f.host.has(hostPath("/userfs/slot.save")), false);
}

async function testRenameWriteFailurePreservesOldSave() {
  const f = await fixture();
  put(f.host, hostPath("/userfs/old.save"), [1, 2]);
  await f.sdk.restorePersistentPaths();
  f.virtual.delete("/userfs/old.save");
  put(f.virtual, "/userfs/new.save", [1, 2]);
  f.control.write = (options) => {
    f.host.set(options.filePath, new Uint8Array([1]));
    options.fail(new Error("quota exhausted"));
  };
  await assert.rejects(f.sdk.syncfs(), /quota exhausted/);
  assert.deepEqual([...f.host.get(hostPath("/userfs/old.save"))], [1, 2], "failed rename must retain the last complete save");
  assert.equal(f.calls.unlinks.length, 0);
  delete f.control.write;
  await f.sdk.syncfs();
  assert.equal(f.host.has(hostPath("/userfs/old.save")), false);
  assert.deepEqual([...f.host.get(hostPath("/userfs/new.save"))], [1, 2]);
}

async function testTypeConflictsFailBeforeHostMutations() {
  for (const initialDirectory of [false, true]) {
    const f = await fixture();
    if (initialDirectory) put(f.host, hostPath("/userfs/slot/child.save"), [2]);
    else put(f.host, hostPath("/userfs/slot"), [1]);
    await f.sdk.restorePersistentPaths();
    put(f.virtual, "/userfs/unrelated-new.save", [3]);
    if (initialDirectory) {
      f.virtual.delete("/userfs/slot/child.save");
      put(f.virtual, "/userfs/slot", [4]);
    } else {
      put(f.virtual, "/userfs/slot", null);
      put(f.virtual, "/userfs/slot/child.save", [4]);
    }
    await assert.rejects(f.sdk.syncfs(), /conflicts with a host (directory|file)/);
    assert.equal(f.calls.writes.length, 0);
    assert.equal(f.calls.unlinks.length, 0);
    assert.equal(f.calls.rmdirs.length, 0);
    const preservedPath = initialDirectory ? "/userfs/slot/child.save" : "/userfs/slot";
    assert.deepEqual([...f.host.get(hostPath(preservedPath))], initialDirectory ? [2] : [1]);
  }
  const f = await fixture();
  put(f.host, hostPath("/userfs/old-dir"), null);
  await f.sdk.restorePersistentPaths();
  put(f.host, hostPath("/userfs/old-dir/foreign.bin"), [7]);
  f.virtual.delete("/userfs/old-dir");
  await f.sdk.syncfs();
  assert.deepEqual([...f.host.get(hostPath("/userfs/old-dir/foreign.bin"))], [7], "nonempty directories with untracked files are never removed recursively");
}

async function testHashYieldsAndQueuedSyncCapturesMidHashChanges() {
  const f = await fixture();
  const bytes = new Uint8Array(256 * 1024).fill(1);
  let ticks = 0;
  const timer = setInterval(() => { ticks++; }, 0);
  try {
    await f.sdk._persistentDigest(bytes);
    assert.ok(ticks >= 2, "real timers must run between hash chunks");
  } finally {
    clearInterval(timer);
  }
  await f.sdk.restorePersistentPaths();
  put(f.virtual, "/userfs/large.save", bytes);
  const first = f.sdk.syncfs();
  let queued;
  await new Promise((resolve) => setTimeout(() => {
    const updated = bytes.slice();
    updated[updated.length - 1] = 9;
    put(f.virtual, "/userfs/large.save", updated);
    queued = f.sdk.syncfs();
    resolve();
  }, 0));
  await first;
  await queued;
  assert.equal(f.calls.writes.length, 2, "a queued sync rereads content modified during hashing");
  assert.equal(f.host.get(hostPath("/userfs/large.save")).at(-1), 9);
}

async function testTikTokWriteBoundary() {
  const f = await fixture({ platform: "tiktok" });
  put(f.host, hostPath("/userfs/slot.save"), [1]);
  await f.sdk.restorePersistentPaths();
  const reads = f.calls.manager;
  await assert.rejects(f.sdk.syncfs(), /not supported on TikTok Native/);
  await assert.rejects(f.sdk.syncPersistentFiles(["/userfs"], () => {}), /not supported on TikTok Native/);
  assert.equal(f.calls.manager, reads, "write entry points fail before touching the native filesystem");
  assert.equal(f.calls.writes.length, 0);
  assert.equal(f.calls.unlinks.length, 0);
}

await testDigestMatchesSha256();
await testUnchangedEditsDeletesAndRestart();
await testPartialWriteRetryAndRollback();
await testCompletedWritesAndFailedDeletesKeepTheirState();
await testConcurrentSyncSeesChangesAfterInflightSnapshot();
await testRenameWriteFailurePreservesOldSave();
await testTypeConflictsFailBeforeHostMutations();
await testHashYieldsAndQueuedSyncCapturesMidHashChanges();
await testTikTokWriteBoundary();

await test("a nested save renamed during a flush survives restart", async () => {
  const f = await fixture();
  await f.sdk.restorePersistentPaths();
  const saves = "/userfs/godot/app_userdata/Example/saves";
  const temporary = `${saves}/slot.tres.tmp`;
  const slot = `${saves}/slot.tres`;
  const config = `${saves}/game.cfg`;
  put(f.virtual, temporary, [7, 8, 9]);
  put(f.virtual, config, [1, 2]);
  f.control.stat = (target) => {
    if (target !== hostPath(temporary) || !f.virtual.has(temporary)) return;
    f.virtual.set(slot, f.virtual.get(temporary));
    f.virtual.delete(temporary);
    assert.deepEqual([...f.virtual.get(slot)], [7, 8, 9], "Godot can read its save before host writeback");
    assert.equal(f.host.has(hostPath(slot)), false);
  };

  assert.equal(await f.sdk.syncfs(), true, "a single flush must capture the completed save");
  assert.equal(f.host.has(hostPath(temporary)), false);
  assert.deepEqual([...f.host.get(hostPath(slot))], [7, 8, 9]);
  assert.deepEqual([...f.host.get(hostPath(config))], [1, 2]);

  const restarted = await fixture({ host: f.host });
  await restarted.sdk.restorePersistentPaths();
  assert.deepEqual([...restarted.virtual.get(slot)], [7, 8, 9]);
  assert.deepEqual([...restarted.virtual.get(config)], [1, 2]);
});

await test("an empty ConfigFile can be written without blocking later saves", async () => {
  const f = await fixture();
  const empty = "/userfs/saves/empty.cfg";
  const slot = "/userfs/saves/slot.tres";
  put(f.host, hostPath(empty), [1]);
  await f.sdk.restorePersistentPaths();
  put(f.virtual, empty, []);
  put(f.virtual, slot, [7, 8, 9]);
  f.control.write = (options, commit) => {
    if (options.data.byteLength === 0) {
      options.fail({ errCode: 1301002, errMsg: "writeFile:fail data to write is empty" });
    } else commit();
  };
  f.manager.open = (options) => {
    assert.equal(options.flag, "w+");
    assert.equal(options.filePath, hostPath(empty));
    f.host.set(options.filePath, new Uint8Array());
    options.success({ fd: "empty" });
  };
  let closed = false;
  f.manager.close = (options) => {
    assert.equal(options.fd, "empty");
    closed = true;
    options.success({});
  };

  await f.sdk.syncfs();
  assert.equal(closed, true);
  const restarted = await fixture({ host: f.host });
  await restarted.sdk.restorePersistentPaths();
  assert.equal(restarted.virtual.get(empty).byteLength, 0);
  assert.deepEqual([...restarted.virtual.get(slot)], [7, 8, 9]);
});

await test("restore treats a 0-byte save as empty instead of reading it (#13)", async () => {
  const f = await fixture();
  put(f.host, hostPath("/userfs/godot/app_userdata/Game/save.cfg"), []);
  put(f.host, hostPath("/userfs/godot/app_userdata/Game/slot.tres"), [4, 5]);
  const reads = [];
  const original = f.manager.readFile;
  f.manager.readFile = (options) => {
    reads.push(options.filePath);
    // Real-device WeChat returned "" here instead of an empty ArrayBuffer.
    if (f.host.get(options.filePath).byteLength === 0) options.success({ data: "" });
    else original(options);
  };
  await f.sdk.restorePersistentPaths();
  assert.equal(f.virtual.get("/userfs/godot/app_userdata/Game/save.cfg").byteLength, 0);
  assert.deepEqual([...f.virtual.get("/userfs/godot/app_userdata/Game/slot.tres")], [4, 5]);
  assert.deepEqual(reads, [hostPath("/userfs/godot/app_userdata/Game/slot.tres")],
    "a file that stat reports as empty must not depend on readFile");
});

await test("restore accepts \"\" for an empty file when stat reports no size (#13)", async () => {
  const f = await fixture();
  put(f.host, hostPath("/userfs/save.cfg"), []);
  f.manager.stat = (options) => options.success({
    stats: { isDirectory: () => f.host.get(options.path) === null, isFile: () => f.host.get(options.path) !== null },
  });
  f.manager.readFile = (options) => options.success({ data: "" });
  await f.sdk.restorePersistentPaths();
  assert.equal(f.virtual.get("/userfs/save.cfg").byteLength, 0);
});

await test("restore retries non-binary readFile data as base64 and keeps exact bytes (#13)", async () => {
  const f = await fixture();
  const bytes = [...Buffer.from("[save]\nname=\"跳跃\"\n", "utf8"), 0xff, 0x00];
  put(f.host, hostPath("/userfs/save.cfg"), bytes);
  const calls = [];
  f.manager.readFile = (options) => {
    calls.push(options.encoding || "none");
    const data = Buffer.from(f.host.get(options.filePath));
    // Without encoding the host decoded the file as text (lossy for 0xff).
    if (!options.encoding) options.success({ data: data.toString("utf8") });
    else options.success({ data: data.toString(options.encoding) });
  };
  await f.sdk.restorePersistentPaths();
  assert.deepEqual(calls, ["none", "base64"]);
  assert.deepEqual([...f.virtual.get("/userfs/save.cfg")], bytes);
});

await test("restore accepts an ArrayBuffer created in another realm (#13)", async () => {
  const f = await fixture();
  put(f.host, hostPath("/userfs/save.cfg"), [1, 2, 3]);
  f.manager.readFile = (options) => options.success({
    data: vm.runInNewContext("new Uint8Array([1, 2, 3]).buffer"),
  });
  await f.sdk.restorePersistentPaths();
  assert.deepEqual([...f.virtual.get("/userfs/save.cfg")], [1, 2, 3]);
});

await test("an unreadable save is skipped, startup continues, and writeback keeps it (#13)", async () => {
  const f = await fixture();
  put(f.host, hostPath("/userfs/broken.cfg"), [9, 9, 9]);
  put(f.host, hostPath("/userfs/good.cfg"), [1]);
  const original = f.manager.readFile;
  f.manager.readFile = (options) => {
    if (options.filePath.endsWith("broken.cfg")) {
      if (options.encoding) options.fail({ errMsg: "readFile:fail unknown" });
      else options.success({ data: undefined });
    } else original(options);
  };
  const warnings = [];
  const warn = console.warn;
  console.warn = (...args) => warnings.push(args.join(" "));
  try {
    await f.sdk.restorePersistentPaths();
  } finally {
    console.warn = warn;
  }
  assert.equal(f.virtual.has("/userfs/broken.cfg"), false);
  assert.deepEqual([...f.virtual.get("/userfs/good.cfg")], [1]);
  assert.ok(warnings.some((line) => line.includes("/userfs/broken.cfg")
    && line.includes("undefined") && line.includes("stat size 3")), warnings.join("\n"));

  put(f.virtual, "/userfs/good.cfg", [2]);
  await f.sdk.syncfs();
  assert.deepEqual([...f.host.get(hostPath("/userfs/broken.cfg"))], [9, 9, 9],
    "a skipped file must not be deleted by the next writeback");
  assert.deepEqual([...f.host.get(hostPath("/userfs/good.cfg"))], [2]);
});

await test("TikTok starts with an empty virtual user directory when no host saves exist", async () => {
  const f = await fixture({ platform: "tiktok" });
  f.manager.access = (options) => options.fail({ errMsg: "access:fail file or directory does not exist" });
  f.virtual.delete("/userfs");
  assert.equal((await f.sdk.restorePersistentPaths()).entries, 0);
  assert.equal(f.virtual.get("/userfs"), null);
  assert.deepEqual(f.calls.mkdirs, []);
});

await test("instrumented FS dirty tracking skips idle ticks, hashes only mutated files, and uses zero-copy lookupPath", async () => {
  for (const name of ["wx", "tt", "TTMinis", "GameGlobal", "PlatformRuntime", "__godotMiniGamePlatformRuntime"]) {
    delete globalThis[name];
  }
  const host = new Map();
  put(host, "/host-data", null);
  put(host, hostPath("/userfs/a.bin"), new Uint8Array(64).fill(1));
  put(host, hostPath("/userfs/b.bin"), new Uint8Array(64).fill(2));

  const virtual = new Map();
  put(virtual, "/userfs", null);
  const stats = { readdir: 0, readFile: 0, lookupPath: 0, hostWrites: [], hostUnlinks: [] };
  const complete = (options, action) => {
    try { options.success(action() || {}); } catch (error) { options.fail(error); }
  };
  const manager = {
    access(o) { complete(o, () => { if (!host.has(o.path)) throw isMissing(o.path); }); },
    mkdir(o) {
      complete(o, () => {
        let cur = "";
        for (const part of o.dirPath.split("/").filter(Boolean)) {
          cur += `/${part}`;
          if (!host.has(cur)) host.set(cur, null);
        }
      });
    },
    readdir(o) { complete(o, () => ({ files: children(host, o.dirPath) })); },
    stat(o) {
      complete(o, () => {
        const target = o.path || o.filePath;
        if (!host.has(target)) throw isMissing(target);
        const dir = host.get(target) === null;
        return { stats: { isDirectory: () => dir, isFile: () => !dir } };
      });
    },
    readFile(o) {
      complete(o, () => {
        if (!host.has(o.filePath)) throw isMissing(o.filePath);
        return { data: host.get(o.filePath).slice().buffer };
      });
    },
    writeFile(o) {
      stats.hostWrites.push(o.filePath);
      complete(o, () => { host.set(o.filePath, new Uint8Array(o.data).slice()); });
    },
    unlink(o) {
      stats.hostUnlinks.push(o.filePath);
      complete(o, () => { host.delete(o.filePath); });
    },
    rmdir(o) { complete(o, () => { host.delete(o.dirPath); }); },
  };
  globalThis.wx = { env: { USER_DATA_PATH: "/host-data" }, getFileSystemManager: () => manager };
  const runtimeUrl = moduleUrl(fs.readFileSync(path.join(commonRoot, "js/platform_runtime.js"), "utf8"));
  const sdkSource = fs.readFileSync(path.join(commonRoot, "js/libs/sdk.js"), "utf8")
    .replace('"../platform_runtime"', JSON.stringify(runtimeUrl));
  const { GodotSDK } = await import(moduleUrl(sdkSource));
  const sdk = new GodotSDK();
  const Module = {};
  const FS = {
    readdir(target) { stats.readdir++; return [".", "..", ...children(virtual, target)]; },
    stat(target) { return { mode: virtual.get(target) === null ? "dir" : "file" }; },
    isDir: (mode) => mode === "dir",
    isFile: (mode) => mode === "file",
    lookupPath(target) {
      stats.lookupPath++;
      const data = virtual.get(target);
      if (data === undefined) throw isMissing(target);
      return { node: data === null ? { contents: null, usedBytes: 0 } : { contents: data, usedBytes: data.byteLength } };
    },
    readFile(target) {
      stats.readFile++;
      if (!virtual.has(target)) throw isMissing(target);
      return virtual.get(target).slice();
    },
    getPath(node) { return node && node.__path ? node.__path : ""; },
    open(target, flags) {
      // Mirror real Emscripten FS.open: overwriting an existing file calls
      // FS.truncate(node, 0) with a node object (not a string path).
      const existed = virtual.has(target);
      if (existed && (flags === "w" || (typeof flags === "number" && (flags & 512)))) {
        FS.truncate({ __path: target }, 0);
      }
      return { path: target };
    },
    write(stream, buf) {
      if (!stream.path.startsWith("/dev/")) put(virtual, stream.path, buf);
      return buf.byteLength;
    },
    writeFile(target, data) {
      const st = FS.open(target, 577);
      FS.write(st, data);
    },
    unlink(target) { virtual.delete(target); },
    rename(from, to) { const v = virtual.get(from); virtual.delete(from); virtual.set(to, v); },
    truncate(target) {
      const p = typeof target === "string" ? target : FS.getPath(target);
      put(virtual, p, new Uint8Array(0));
    },
    ftruncate(fd) { put(virtual, fd.path, new Uint8Array(0)); },
    mkdir(target) { put(virtual, target, null); },
    mkdirTree(target) { put(virtual, target, null); },
    rmdir(target) { virtual.delete(target); },
  };
  vm.runInNewContext(copyPatch, { Module, GodotFS: { ENOENT: 44, _mount_points: ["/userfs"] }, FS });
  sdk.set_engine({
    ensureFSDirectory(target) { FS.mkdirTree(target); },
    copyToFS(target, bytes) { FS.writeFile(target, bytes); },
    copyFSToAdapter: (adapter, roots) => Module.copyFSToAdapter(adapter, roots),
    getPersistentDirtyGeneration: () => Module.getPersistentDirtyGeneration(),
  });

  // Preload + apply restores both files and records clean dirty generation.
  const preloaded = await sdk.preloadPersistentPaths(["/userfs"]);
  const restored = await sdk.applyPreloadedPersistentPaths(preloaded);
  assert.equal(restored.entries, 2);

  // Idle syncfs must short-circuit without walking or reading FS, even after
  // console/stdout writes to /dev/stdout.
  stats.readdir = 0;
  stats.readFile = 0;
  stats.lookupPath = 0;
  FS.write({ path: "/dev/stdout" }, new Uint8Array([65, 10]));
  await sdk.syncfs();
  assert.equal(stats.readdir, 0, "idle syncfs must skip FS.readdir");
  assert.equal(stats.readFile, 0, "idle syncfs must skip FS.readFile");
  assert.equal(stats.lookupPath, 0, "idle syncfs must skip FS.lookupPath");
  assert.deepEqual(stats.hostWrites, []);

  // Mutate only a.bin via FS.open + FS.write; only a.bin should be looked up and written.
  const stream = FS.open("/userfs/a.bin", "w");
  FS.write(stream, new Uint8Array([9, 8, 7, 6]));
  await sdk.syncfs();
  assert.equal(stats.readFile, 0, "zero-copy lookupPath should avoid FS.readFile");
  assert.equal(stats.lookupPath, 1, "only the single dirty file should be read");
  assert.deepEqual(stats.hostWrites, [hostPath("/userfs/a.bin")]);
  assert.deepEqual([...host.get(hostPath("/userfs/a.bin"))], [9, 8, 7, 6]);

  // Rename b.bin -> c.bin and verify delete + write propagation.
  stats.hostWrites.length = 0;
  stats.lookupPath = 0;
  FS.rename("/userfs/b.bin", "/userfs/c.bin");
  await sdk.syncfs();
  assert.deepEqual(stats.hostWrites, [hostPath("/userfs/c.bin")]);
  assert.deepEqual(stats.hostUnlinks, [hostPath("/userfs/b.bin")]);
  assert.equal(host.has(hostPath("/userfs/b.bin")), false);
  assert.equal(host.get(hostPath("/userfs/c.bin")).byteLength, 64);
});

console.log("persistence_sync.test.mjs: ok");
