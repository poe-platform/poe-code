import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs";
import {readFuseFile, writeFuseFile, renameFusePath, symlinkFusePath} from "@poe-code/safe-fs/runtime-core";
import {FsError} from "@poe-code/safe-fs/contracts";
import {RustWasmBash} from "./index.js";

async function fixture(input, overrides = {}) {
  const raw = createMemoryFuseFileSystem();
  await writeFuseFile(raw, "/input", Buffer.from(input));
  const calls = [], handles = new Set();
  const fs = new Proxy(raw, {get(target, key) {
    const method = overrides[key] ?? target[key];
    if (typeof method !== "function") return method;
    return async (...args) => {
      calls.push(key);
      if (key === "release") assert.ok(handles.delete(args[1]), "release each handle exactly once");
      const result = await method.call(target, ...args, raw);
      if (["open", "openSnapshot", "openReadRange"].includes(key)) handles.add(result);
      return result;
    };
  }});
  const bash = new RustWasmBash({fs, cwd: "/", forceNative: true});
  return {raw, calls, handles, bash};
}

test("native wc byte-only counts admit files without payload reads", async () => {
  for (const size of [5200000, 65537, 0]) {
    const input = Buffer.alloc(size, 97);
    const {raw, calls, handles, bash} = await fixture(input);
    try {
      // Repeat the public native measurement; setup and input validation are excluded.
      for (let run = 0; run < 3; run++) {
        calls.length = 0;
        const result = await bash.exec("wc -c /input", {limits: {maxInputBytes: 32 * 1024 * 1024}});
        assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, `${size} /input\n`, ""]);
        assert.equal(calls.filter(key => key === "read").length, 0, `${size} bytes: ${calls.join(", ")}`);
        assert.equal(calls.filter(key => key === "release").length, 1);
        assert.equal(calls.filter(key => key === "fileInfo").length, 1);
        assert.equal(handles.size, 0);
        assert.equal(bash._companion, null);
      }
      assert.deepEqual(Buffer.from(await readFuseFile(raw, "/input")), input);
    } finally {await bash.dispose();}
  }
});

test("native wc preserves byte options, symlinks, repeated operands, and totals", async () => {
  const {raw, calls, handles, bash} = await fixture("abc\n");
  await symlinkFusePath(raw, "/input", "/link");
  await writeFuseFile(raw, "/names", Buffer.from("/input\0/link\0"));
  try {
    for (const [command, expected] of [
      ["wc --bytes /link", "4 /link\n"],
      ["wc -cc -- /input", "4 /input\n"],
      ["wc -c /input /input", "4 /input\n4 /input\n8 total\n"],
      ["wc -c --total=always /input", "4 /input\n4 total\n"],
      ["wc -c --total=only /input /link", "8\n"],
      ["wc -c --total=never /input /link", "4 /input\n4 /link\n"],
    ]) {
      calls.length = 0;
      const result = await bash.exec(command);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, expected, ""], command);
      assert.ok(!calls.includes("read"), command);
      assert.equal(handles.size, 0);
    }
    const listed = await bash.exec("wc -c --files0-from=/names");
    assert.deepEqual([listed.exitCode, listed.stdout, listed.stderr], [0, "4 /input\n4 /link\n8 total\n", ""]);
  } finally {await bash.dispose();}
});

for (const mode of ["nonseekable", "unsupported-info", "unsupported-snapshot"]) {
  test(`native wc preserves ${mode} handle behavior`, async () => {
    const overrides = mode === "unsupported-snapshot" ? {
      openSnapshot() {throw new FsError("ENOTSUP");},
    } : {
      async fileInfo(ino, fh, options, raw) {
        if (mode === "unsupported-info") throw new FsError("ENOTSUP");
        return {...await raw.fileInfo(ino, fh, options), seekable: false};
      },
    };
    const {calls, handles, bash} = await fixture("abc\n", overrides);
    try {
      const result = await bash.exec("wc -c /input");
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "4 /input\n", ""]);
      if (mode !== "unsupported-snapshot") assert.ok(calls.includes("read"));
      assert.equal(calls.filter(key => key === "release").length, 1);
      assert.equal(handles.size, 0);
    } finally {await bash.dispose();}
  });
}

for (const mode of ["overwrite-before-open", "overwrite-after-open", "replace-path"]) {
  test(`native wc uses opened inode metadata during ${mode}`, async () => {
    const {calls, handles, bash} = await fixture("original", {
      async openSnapshot(ino, options, raw) {
        if (mode === "overwrite-before-open") await writeFuseFile(raw, "/input", Buffer.from("new"));
        const fh = await raw.openSnapshot(ino, options);
        if (mode === "replace-path") await renameFusePath(raw, "/input", "/old");
        if (mode !== "overwrite-before-open") await writeFuseFile(raw, "/input", Buffer.from("new"));
        return fh;
      },
    });
    try {
      const result = await bash.exec("wc -c /input");
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, `${mode === "overwrite-before-open" ? 3 : 8} /input\n`, ""]);
      assert.ok(!calls.includes("read"));
      assert.equal(handles.size, 0);
    } finally {await bash.dispose();}
  });
}

test("native wc streams stdin and mixed counts", async () => {
  const {calls, handles, bash} = await fixture("abc\n");
  try {
    for (const flags of ["-lc", "-wc", "-mc", "-Lc", ""]) {
      calls.length = 0;
      const result = await bash.exec(`wc ${flags} /input`);
      assert.deepEqual([result.exitCode, result.stderr], [0, ""]);
      assert.ok(calls.includes("read"), flags);
      assert.equal(handles.size, 0);
    }
    const stdin = {async *[Symbol.asyncIterator]() {yield Buffer.from("abc"); yield Buffer.from("\n");}};
    const result = await bash.exec("wc -c - -", {stdin});
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "      4 -\n      0 -\n      4 total\n", ""]);
  } finally {await bash.dispose();}
});

test("native wc byte-only counts enforce byte limits without reading payloads", async () => {
  const {calls, handles, bash} = await fixture("abcd");
  try {
    await assert.rejects(bash.exec("wc -c /input; echo AFTER", {limits: {maxInputBytes: 3}}), {limit: "maxInputBytes"});
    assert.ok(!calls.includes("read"));
    assert.equal(handles.size, 0);
    const exact = await bash.exec("wc -c /input", {limits: {maxInputBytes: 4}});
    assert.deepEqual([exact.exitCode, exact.stdout, exact.stderr], [0, "4 /input\n", ""]);
  } finally {await bash.dispose();}
});

for (const mode of ["denied", "revision", "info-error", "cancel", "release-error"]) {
  test(`native wc preserves ${mode} checks and cleanup`, async () => {
    const controller = new AbortController(), reason = new Error("stop wc");
    const {calls, handles, bash} = await fixture("abcd", {
      async openSnapshot(ino, options, raw) {
        if (mode === "denied") throw new FsError("EACCES");
        return raw.openSnapshot(ino, options);
      },
      async getattr(ino, fh, options, raw) {
        if (fh !== undefined && mode === "revision") throw new FsError("EAGAIN");
        return raw.getattr(ino, fh, options);
      },
      async fileInfo(ino, fh, options, raw) {
        if (mode === "info-error") throw new FsError("EIO");
        if (mode === "cancel") controller.abort(reason);
        return raw.fileInfo(ino, fh, options);
      },
      async release(ino, fh, options, raw) {
        await raw.release(ino, fh, options);
        if (mode === "release-error") throw new FsError("EIO");
      },
    });
    try {
      const execution = bash.exec("wc -c /input", {signal: controller.signal});
      if (mode === "cancel") await assert.rejects(execution, error => error === reason);
      else {
        const result = await execution;
        assert.equal(result.exitCode, 1);
        assert.equal(result.stdout, "");
        assert.ok(result.stderr.includes({denied: "EACCES", revision: "EAGAIN", "info-error": "EIO", "release-error": "EIO"}[mode]), result.stderr);
      }
      assert.equal(handles.size, 0);
      assert.equal(calls.filter(key => key === "release").length, mode === "denied" ? 0 : 1);
    } finally {await bash.dispose();}
  });
}

test("native wc preserves missing and directory operand errors", async () => {
  const {handles, bash} = await fixture("abcd");
  try {
    for (const [path, error, stdout] of [["/missing", "ENOENT", ""], ["/", "EISDIR", "0 /\n"]]) {
      const result = await bash.exec(`wc -c ${path}`);
      assert.equal(result.exitCode, 1);
      assert.equal(result.stdout, stdout);
      assert.ok(result.stderr.includes(error), result.stderr);
      assert.equal(handles.size, 0);
    }
  } finally {await bash.dispose();}
});
