import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile, renameFusePath, setattrFusePath } from "@poe-code/safe-fs/runtime-core";
import { FsError } from "@poe-code/safe-fs/contracts";
import { RustWasmBash } from "./index.js";

async function fixture(input, overrides = {}) {
  const raw = createMemoryFuseFileSystem();
  await writeFuseFile(raw, "/input", input);
  const reads = [], handles = new Set();
  const fs = {
    ...raw,
    ...overrides,
    async open(...args) { const fh = await raw.open(...args); handles.add(fh); return fh; },
    async openSnapshot(...args) {
      const fh = await (overrides.openSnapshot ? overrides.openSnapshot(...args, raw) : raw.openSnapshot(...args));
      handles.add(fh);
      return fh;
    },
    ...(raw.openReadRange ? { async openReadRange(...args) {
      const fh = await raw.openReadRange(...args);
      handles.add(fh);
      return fh;
    } } : {}),
    async read(ino, fh, offset, length, options) {
      const bytes = await (overrides.read ?? raw.read)(ino, fh, offset, length, options, raw);
      reads.push([offset, bytes.length]);
      return bytes;
    },
    async fileInfo(...args) {
      return overrides.fileInfo ? overrides.fileInfo(...args, raw) : raw.fileInfo(...args);
    },
    async release(ino, fh, options) {
      handles.delete(fh);
      await raw.release(ino, fh, options);
      await overrides.release?.();
    },
  };
  return { raw, fs, reads, handles, bash: new RustWasmBash({ fs, cwd: "/", forceNative: true }) };
}

for (const lines of [2000, 100000]) {
  test(`native tail reads bounded suffixes of ${lines} records`, async () => {
    const input = Buffer.from(Array.from({ length: lines }, (_, i) => `${String(i).padStart(6, "0")} The quick brown fox jumps over the lazy dog.\n`).join(""));
    const { raw, reads, handles, bash } = await fixture(input);
    try {
      for (const [flags, expected, maximum] of [
        ["-n 10", input.subarray(-520), 65536],
        ["-c 10", input.subarray(-10), 10],
        ["-n 0", Buffer.alloc(0), 0],
      ]) {
        reads.length = 0;
        const result = await bash.exec(`tail ${flags} /input`);
        assert.deepEqual([result.exitCode, result.stderr], [0, ""]);
        assert.deepEqual(Buffer.from(result.stdoutBytes), expected);
        const total = reads.reduce((n, [, length]) => n + length, 0);
        assert.ok(total <= maximum, `read ${total} bytes for ${flags}, expected at most ${maximum}`);
        assert.equal(handles.size, 0);
        assert.equal(bash._companion, null);
        assert.deepEqual(Buffer.from(await readFuseFile(raw, "/input")), input);
      }
    } finally { await bash.dispose(); }
  });
}

// Compact GNU suffix oracles, including a delimiter exactly at a block boundary.
for (const [label, input, flags, expected] of [
  ["empty", "", "-n 10", ""],
  ["empty bytes", "", "-c 10", ""],
  ["one delimiter", "\n", "-n 1", "\n"],
  ["terminated", "a\nb\nc\n", "-n 2", "b\nc\n"],
  ["unterminated", "a\nb\nc", "-n 2", "b\nc"],
  ["blank records", "a\n\n\n", "-n 2", "\n\n"],
  ["NUL", "a\0b\0c\0", "-z -n 2", "b\0c\0"],
  ["NUL unterminated", "a\0b\0c", "-z -n 1", "c"],
  ["binary", Buffer.from([255, 0, 128, 10, 254]), "-c 3", Buffer.from([128, 10, 254])],
  ["oversize count", "a\nb\n", "-n 9007199254740991", "a\nb\n"],
  ["long record", "old\n" + "x".repeat(140000) + "\nlast", "-n 2", "x".repeat(140000) + "\nlast"],
  ["no delimiters", "x".repeat(140000), "-n 1", "x".repeat(140000)],
  ["block boundary", "old\n" + "x".repeat(65536), "-n 1", "x".repeat(65536)],
  ["byte blocks", "old" + "x".repeat(140000), "-c 140000", "x".repeat(140000)],
  ["plus lines", "a\nb\nc\n", "-n +2", "b\nc\n"],
  ["plus bytes", "abcdef", "-c +3", "cdef"],
]) {
  test(`native tail preserves ${label}`, async () => {
    const { reads, handles, bash } = await fixture(Buffer.from(input));
    try {
      const result = await bash.exec(`tail ${flags} /input`);
      assert.deepEqual([result.exitCode, result.stderr], [0, ""]);
      assert.deepEqual(Buffer.from(result.stdoutBytes), Buffer.from(expected));
      assert.ok(reads.reduce((n, [, length]) => n + length, 0) <= Buffer.byteLength(input));
      assert.equal(handles.size, 0);
    } finally { await bash.dispose(); }
  });
}

for (const mode of ["short", "overwrite", "rename", "read-error", "premature-eof", "overread", "cancel", "cleanup-error"]) {
  test(`native tail handles ${mode} and releases its snapshot`, async () => {
    const input = Buffer.from("prefix\n" + "x".repeat(70000) + "\nlast\n");
    const controller = new AbortController();
    const reason = new Error("stop tail");
    let calls = 0;
    const { handles, bash } = await fixture(input, {
      async read(ino, fh, offset, length, options, raw) {
        calls++;
        if (calls === 1 && mode === "overwrite") await writeFuseFile(raw, "/input", Buffer.from("new\n"));
        if (calls === 1 && mode === "rename") {
          await renameFusePath(raw, "/input", "/old");
          await writeFuseFile(raw, "/input", Buffer.from("new\n"));
        }
        if (calls === 2 && mode === "read-error") throw new FsError("EIO");
        if (calls === 2 && mode === "premature-eof") return new Uint8Array();
        if (calls === 2 && mode === "cancel") controller.abort(reason);
        const bytes = await raw.read(ino, fh, offset, mode === "short" ? Math.min(length, 997) : length, options);
        return mode === "overread" ? Buffer.concat([bytes, Buffer.alloc(1)]) : bytes;
      },
      release() { if (mode === "cleanup-error") throw new FsError("EIO"); },
    });
    try {
      const execution = bash.exec("tail -n 2 /input", { signal: controller.signal });
      if (mode === "cancel") await assert.rejects(execution, error => error === reason);
      else {
        const result = await execution;
        if (["short", "overwrite", "rename"].includes(mode)) {
          assert.deepEqual([result.exitCode, result.stderr], [0, ""]);
          assert.deepEqual(Buffer.from(result.stdoutBytes), input.subarray(7));
        } else {
          assert.equal(result.exitCode, 1);
          assert.match(result.stderr, /EIO/);
        }
      }
      assert.equal(handles.size, 0);
    } finally { await bash.dispose(); }
  });
}

for (const mode of ["absent", "unsupported", "nonseekable", "unknown-info"]) {
  test(`native tail streams when snapshots are ${mode}`, async () => {
    const input = Buffer.from("a\n".repeat(100000) + "last\n");
    const overrides = ["absent", "unsupported"].includes(mode) ? {
      openSnapshot() { throw new FsError("ENOTSUP"); },
    } : {
      async fileInfo(ino, fh, options, raw) {
        if (mode === "unknown-info") throw new FsError("ENOTSUP");
        return { ...await raw.fileInfo(ino, fh, options), seekable: false };
      },
    };
    const { fs, reads, handles, bash } = await fixture(input, overrides);
    if (mode === "absent") delete fs.openSnapshot;
    try {
      const result = await bash.exec("tail -n 1 /input");
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "last\n", ""]);
      assert.equal(reads.reduce((n, [, length]) => n + length, 0), input.length);
      assert.equal(handles.size, 0);
    } finally { await bash.dispose(); }
  });
}

test("native tail keeps fallback on the resolved inode after a pathname replacement", async () => {
  let replaced = false;
  const { handles, bash } = await fixture(Buffer.from("old\nlast\n"), {
    async openSnapshot(_ino, _options, raw) {
      if (!replaced) {
        replaced = true;
        await renameFusePath(raw, "/input", "/old");
        await writeFuseFile(raw, "/input", Buffer.from("replacement\n"));
      }
      throw new FsError("ENOTSUP");
    },
  });
  try {
    const result = await bash.exec("tail -n 1 /input");
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "last\n", ""]);
    assert.equal(handles.size, 0);
  } finally { await bash.dispose(); }
});

test("native tail charges bounded reads at exact input and output limits", async () => {
  const { reads, handles, bash } = await fixture(Buffer.from("prefix\n" + "x".repeat(100000) + "\nlast\n"));
  try {
    for (const [flags, limit] of [["-c 5", 5], ["-n 1", 6]]) {
      reads.length = 0;
      const result = await bash.exec(`tail ${flags} /input`, { limits: { maxInputBytes: limit, maxOutputBytes: 5 } });
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "last\n", ""]);
      assert.equal(reads.reduce((n, [, length]) => n + length, 0), limit);
      for (const limits of [{ maxInputBytes: limit - 1 }, { maxOutputBytes: 4 }]) {
        await assert.rejects(bash.exec(`tail ${flags} /input`, { limits }), /max(Input|Output)Bytes/);
        assert.equal(handles.size, 0);
      }
    }
    await assert.rejects(bash.exec("tail -n 1 /input", { limits: { maxInputBytes: 0 } }), /maxInputBytes/);
    assert.equal(handles.size, 0);
  } finally { await bash.dispose(); }
});

test("native tail preserves headers, permission failures and streaming stdin", async () => {
  const { raw, handles, bash } = await fixture(Buffer.from("a\nb\n"));
  try {
    await writeFuseFile(raw, "/second", Buffer.from("x\ny\n"));
    const result = await bash.exec("tail -n 1 /input /missing /second -", { stdin: "p\nq\n" });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "==> /input <==\nb\n\n==> /second <==\ny\n\n==> standard input <==\nq\n");
    assert.match(result.stderr, /ENOENT/);
    await setattrFusePath(raw, "/input", { mode: 0 });
    const denied = await bash.exec("tail -vn 1 /input");
    assert.deepEqual([denied.exitCode, denied.stdout], [1, ""]);
    assert.match(denied.stderr, /EACCES/);
    assert.equal(handles.size, 0);
  } finally { await bash.dispose(); }
});

for (const mode of ["snapshot-error", "info-error", "cancel-open"]) {
  test(`native tail does not hide ${mode} behind streaming fallback`, async () => {
    const controller = new AbortController();
    const reason = new Error("stop snapshot admission");
    let ordinaryOpens = 0;
    const { fs, reads, handles, bash } = await fixture(Buffer.from("a\nb\n"), {
      async openSnapshot(ino, options, raw) {
        if (mode === "snapshot-error") throw new FsError("EACCES");
        const fh = await raw.openSnapshot(ino, options);
        if (mode === "cancel-open") controller.abort(reason);
        return fh;
      },
      async fileInfo(ino, fh, options, raw) {
        if (mode === "info-error") throw new FsError("EIO");
        return raw.fileInfo(ino, fh, options);
      },
    });
    const open = fs.open;
    fs.open = async (...args) => { ordinaryOpens++; return open(...args); };
    try {
      const execution = bash.exec("tail -vn 1 /input", { signal: controller.signal });
      if (mode === "cancel-open") await assert.rejects(execution, error => error === reason);
      else {
        const result = await execution;
        assert.deepEqual([result.exitCode, result.stdout], [1, ""]);
        assert.match(result.stderr, mode === "snapshot-error" ? /EACCES/ : /EIO/);
      }
      assert.equal(ordinaryOpens, 0);
      assert.equal(reads.length, 0);
      assert.equal(handles.size, 0);
    } finally { await bash.dispose(); }
  });
}
