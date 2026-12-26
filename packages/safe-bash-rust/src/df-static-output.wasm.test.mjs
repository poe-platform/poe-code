import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { FsError, mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createRustWasmBash } from "./index.js";

// Complete pre-change outputs shared with the native Rust route.
const cases = JSON.parse(readFileSync(new URL("../tests/fixtures/df-output.json", import.meta.url), "utf8"));

test("df static output skips usage enumeration in Rust/WASM", async () => {
  const fs = createMemoryFuseFileSystem();
  for (const path of ["/workspace", "/tmp", "/proc"]) await mkdirFusePath(fs, path);
  for (let i = 0; i < 3; i++) await writeFuseFile(fs, `/workspace/item-${i}`, Buffer.from("x"));
  let enumerations = 0, itemLookups = 0, cancelRead;
  const handles = new Set();
  const view = new Proxy(fs, { get(target, key) {
    const method = target[key];
    if (typeof method !== "function") return method;
    return async (...args) => {
      if (key === "readdir") enumerations++;
      if (key === "lookup" && Buffer.from(args[1]).toString().startsWith("item-")) itemLookups++;
      const result = await method.apply(target, args);
      if (key === "opendir") handles.add(result);
      if (key === "releasedir") assert.ok(handles.delete(args[1]));
      if (key === "readdir" && cancelRead) { cancelRead.abort(); cancelRead = undefined; }
      return result;
    };
  }});
  const shell = await createRustWasmBash({ cwd: "/", forceNative: true, deviceView: "provided", env: { LC_ALL: "C" } });
  try {
    for (const { command, usage, exitCode, stdout, stderr } of cases) {
      enumerations = itemLookups = 0;
      const result = await shell.exec(command, { fs: view });
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [exitCode, stdout, stderr], command);
      assert.equal(handles.size, 0, command);
      assert.equal(shell._companion, null);
      if (usage) {
        assert.ok(enumerations > 0, command);
        assert.ok(itemLookups >= 3, command);
      } else {
        assert.equal(enumerations, 0, command);
        if (!command.includes("item-")) assert.equal(itemLookups, 0, command);
      }
    }

    enumerations = 0;
    await assert.rejects(shell.exec("df --output=source /", { fs: view, signal: AbortSignal.abort() }), { name: "AbortError" });
    assert.equal(enumerations, 0);
    cancelRead = new AbortController();
    await assert.rejects(shell.exec("df --output=used /", { fs: view, signal: cancelRead.signal }), { name: "AbortError" });
    assert.ok(enumerations > 0);
    assert.equal(handles.size, 0);

    const limited = await shell.exec("df --output=source /", { fs: view, limits: { maxFileSystemOperations: 0 } });
    assert.deepEqual([limited.exitCode, limited.stdout, limited.stderr], [0, "Filesystem\nsandbox-vfs\n", ""]);
    for (const command of ["df --output=used /", "df --output=source /workspace/item-0"]) {
      await assert.rejects(shell.exec(command, { fs: view, limits: { maxFileSystemOperations: 0 } }), /maxFileSystemOperations/);
      assert.equal(handles.size, 0);
    }
    await assert.rejects(shell.exec("df --output=source /", { fs: view, limits: { maxOutputBytes: 1 } }), /maxOutputBytes/);
    const recovered = await shell.exec("df -B1 --output=used /", { fs: view });
    assert.deepEqual([recovered.exitCode, recovered.stdout, recovered.stderr], [0, " Used\n 8195\n", ""]);
    assert.equal(handles.size, 0);
  } finally { await shell.dispose(); }
});

for (const operation of ["readdir", "lookup", "tmp-readdir"]) {
  for (const code of ["EFBIG", "EIO", "ECANCELED", "ENOENT"]) {
    test(`df stops after ${operation} ${code} without publishing partial usage`, async () => {
      const fs = createMemoryFuseFileSystem();
      for (const path of ["/workspace", "/tmp", "/proc"]) await mkdirFusePath(fs, path);
      for (let i = 0; i < 3; i++) await writeFuseFile(fs, `/workspace/item-${i}`, Buffer.from("x"));
      let enumerations = 0, itemLookups = 0;
      const handles = new Set();
      const view = new Proxy(fs, { get(target, key) {
        const method = target[key];
        if (typeof method !== "function") return method;
        return async (...args) => {
          if (key === "readdir") enumerations++;
          const item = key === "lookup" && Buffer.from(args[1]).toString().startsWith("item-");
          if (item) itemLookups++;
          if ((key === operation && (key === "readdir" || item)) ||
              (operation === "tmp-readdir" && key === "readdir" && enumerations === 3)) {
            throw new FsError(code, { message: `injected df ${operation} failure`, syscall: operation });
          }
          const result = await method.apply(target, args);
          if (key === "opendir") handles.add(result);
          if (key === "releasedir") assert.ok(handles.delete(args[1]));
          return result;
        };
      }});
      const shell = await createRustWasmBash({ cwd: "/", forceNative: true, deviceView: "provided" });
      try {
        const result = await shell.exec("df --output=used /", { fs: view });
        assert.equal(result.exitCode, 1);
        assert.equal(result.stdout, "");
        assert.match(result.stderr, new RegExp(`df: ${code}:.*injected df ${operation} failure`));
        assert.equal(enumerations, operation === "readdir" ? 1 : operation === "lookup" ? 2 : 3);
        assert.equal(itemLookups, operation === "readdir" ? 0 : operation === "lookup" ? 1 : 3);
        assert.equal(handles.size, 0);
        assert.equal(shell._companion, null);
      } finally { await shell.dispose(); }
    });
  }
}

test("df preserves empty synthetic tmp usage when the directory is absent", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/workspace");
  for (let i = 0; i < 3; i++) await writeFuseFile(fs, `/workspace/item-${i}`, Buffer.from("x"));
  const shell = await createRustWasmBash({ cwd: "/", forceNative: true, deviceView: "provided" });
  try {
    const result = await shell.exec("df -B1 --output=used,iused", { fs });
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, " Used IUsed\n 8195     5\n 4096     1\n", ""]);
  } finally { await shell.dispose(); }
});
