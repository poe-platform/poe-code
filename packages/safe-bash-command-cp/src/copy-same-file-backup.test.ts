import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { linkFusePath, readFuseFile, setattrFusePath, statFusePath, writeFuseFile, type FuseFileSystem } from "@poe-code/safe-fs/runtime-core";
import { FsError, toByteSource, type CommandContext } from "safe-bash-contracts";
import { createCpCommand } from "./index.js";

async function fixture() {
  const backing = createMemoryFuseFileSystem();
  const contents = new Uint8Array(2 * 65536 + 17).fill(42);
  await writeFuseFile(backing, "/s", contents);
  const original = await statFusePath(backing, "/s");
  let references = 0, handles = 0, readBytes = 0, publishedBytes = 0, publications = 0;
  const fs: FuseFileSystem = { ...backing,
    async lookup(...args) { const entry = await backing.lookup(...args); references++; return entry; },
    async forget(...args) { references -= args[1]; return backing.forget(...args); },
    async open(...args) { const handle = await backing.open(...args); handles++; return handle; },
    async release(...args) { handles--; return backing.release(...args); },
    async opendir(...args) { const handle = await backing.opendir(...args); handles++; return handle; },
    async releasedir(...args) { handles--; return backing.releasedir(...args); },
    async read(...args) {
      assert.equal(args[3], 65536);
      assert.equal(readBytes, publishedBytes, "publication consumes each block before the next read");
      const block = await backing.read(...args);
      readBytes += block.length;
      return block;
    },
    async publish(parent, name, source, options) {
      publications++;
      const entry = await backing.publish!(parent, name, (async function* () {
        for await (const block of source) {
          assert.ok(block.length <= 65536);
          publishedBytes += block.length;
          yield block;
        }
      })(), options);
      references++;
      return entry;
    },
  };
  const controller = new AbortController();
  let stderr = "";
  const context: CommandContext = {
    command: "cp", args: ["-fb", "/s", "/s"], fs, cwd: "/", env: {}, signal: controller.signal,
    stdin: toByteSource(""), stdout: { async write() {} },
    stderr: { async write(block) { stderr += new TextDecoder().decode(block); } },
  };
  return { backing, contents, original, context, controller,
    diagnostic: () => stderr,
    counters: () => ({ references, handles, readBytes, publishedBytes, publications }),
  };
}

test("cp -fb copies a regular file onto itself with an independent simple backup", async () => {
  const f = await fixture();
  try {
    assert.equal((await createCpCommand().execute(f.context)).exitCode, 0, f.diagnostic());
    assert.deepEqual(await readFuseFile(f.backing, "/s"), f.contents);
    assert.deepEqual(await readFuseFile(f.backing, "/s~"), f.contents);
    assert.notEqual((await statFusePath(f.backing, "/s")).ino, (await statFusePath(f.backing, "/s~")).ino);
    assert.deepEqual(f.counters(), { references: 0, handles: 0, readBytes: f.contents.length, publishedBytes: f.contents.length, publications: 1 });
    await writeFuseFile(f.backing, "/s", Uint8Array.of(7));
    assert.deepEqual(await readFuseFile(f.backing, "/s~"), f.contents);
  } finally { await f.backing.destroy(); }
});

test("cp --force --backup=numbered creates independent sequential backups of the same file", async () => {
  const f = await fixture();
  try {
    const context = { ...f.context, args: ["--force", "--backup=numbered", "/s", "/s"] };
    const inodes = new Set<bigint>();
    for (let number = 1; number <= 2; number++) {
      assert.equal((await createCpCommand().execute(context)).exitCode, 0, f.diagnostic());
      const backup = `/s.~${number}~`;
      assert.deepEqual(await readFuseFile(f.backing, backup), f.contents);
      inodes.add((await statFusePath(f.backing, backup)).ino!);
    }
    assert.deepEqual(await readFuseFile(f.backing, "/s"), f.contents);
    inodes.add((await statFusePath(f.backing, "/s")).ino!);
    assert.equal(inodes.size, 3);
    assert.deepEqual(f.counters(), { references: 0, handles: 0, readBytes: 2 * f.contents.length, publishedBytes: 2 * f.contents.length, publications: 2 });
  } finally { await f.backing.destroy(); }
});

for (const mode of ["simple", "numbered"]) for (const preserve of [[], ["--preserve=links"], ["-a"], ["--preserve=all"]]) {
  test(`same-file ${mode} backup ${preserve.join(" ")} preserves existing working hard links`, async () => {
    const f = await fixture();
    const backup = mode === "simple" ? "/s~" : "/s.~1~";
    try {
      await linkFusePath(f.backing, "/s", "/alias");
      const result = await createCpCommand().execute({ ...f.context, args: ["--force", `--backup=${mode}`, ...preserve, "/s", "/s"] });
      assert.equal(result.exitCode, 0, f.diagnostic());
      assert.equal((await statFusePath(f.backing, "/s")).ino, f.original.ino);
      assert.equal((await statFusePath(f.backing, "/alias")).ino, f.original.ino);
      assert.notEqual((await statFusePath(f.backing, backup)).ino, f.original.ino);
      await writeFuseFile(f.backing, "/alias", Uint8Array.of(7));
      assert.deepEqual(await readFuseFile(f.backing, "/s"), Uint8Array.of(7));
      assert.deepEqual(await readFuseFile(f.backing, backup), f.contents);
      assert.deepEqual(f.counters(), { references: 0, handles: 0, readBytes: f.contents.length, publishedBytes: f.contents.length, publications: 1 });
    } finally { await f.backing.destroy(); }
  });
}

test("same-file backup applies requested metadata to the independent backup", async () => {
  const f = await fixture();
  try {
    await setattrFusePath(f.backing, "/s", { mode: 0o640, atimeNs: 123000000n, mtimeNs: 456000000n });
    const result = await createCpCommand().execute({ ...f.context, args: ["-fb", "--preserve=mode,timestamps", "/s", "/s"] });
    assert.equal(result.exitCode, 0, f.diagnostic());
    const backup = await statFusePath(f.backing, "/s~");
    assert.equal(backup.mode! & 0o777, 0o640);
    assert.equal(backup.atimeNs, 123000000n);
    assert.equal(backup.mtimeNs, 456000000n);
    assert.equal((await statFusePath(f.backing, "/s")).ino, f.original.ino);
  } finally { await f.backing.destroy(); }
});

for (const options of [[], ["-f"], ["-b"], ["-f", "--backup=none"]]) {
  test(`cp ${options.join(" ")} still rejects the same file`, async () => {
    const f = await fixture();
    try {
      assert.equal((await createCpCommand().execute({ ...f.context, args: [...options, "/s", "/s"] })).exitCode, 1);
      assert.match(f.diagnostic(), /are the same file/);
      assert.deepEqual(await readFuseFile(f.backing, "/s"), f.contents);
      await assert.rejects(statFusePath(f.backing, "/s~"), { code: "ENOENT" });
      assert.deepEqual(f.counters(), { references: 0, handles: 0, readBytes: 0, publishedBytes: 0, publications: 0 });
    } finally { await f.backing.destroy(); }
  });
}

test("cp -fb still rejects distinct names hardlinked to the same file", async () => {
  const f = await fixture();
  try {
    await linkFusePath(f.backing, "/s", "/alias");
    assert.equal((await createCpCommand().execute({ ...f.context, args: ["-fb", "/s", "/alias"] })).exitCode, 1);
    assert.match(f.diagnostic(), /are the same file/);
    assert.deepEqual(await readFuseFile(f.backing, "/s"), f.contents);
    assert.deepEqual(await readFuseFile(f.backing, "/alias"), f.contents);
    await assert.rejects(statFusePath(f.backing, "/alias~"), { code: "ENOENT" });
  } finally { await f.backing.destroy(); }
});

test("same-file backup rejects an oversized source before reading or publishing", async () => {
  const f = await fixture();
  let checked = 0;
  try {
    const result = await createCpCommand().execute({ ...f.context,
      inputBudget: { maxBytes: 1, check(bytes) { checked = bytes; throw new FsError("EFBIG"); } },
    });
    assert.equal(result.exitCode, 1);
    assert.match(f.diagnostic(), /EFBIG/);
    assert.equal(checked, f.contents.length);
    assert.deepEqual(await readFuseFile(f.backing, "/s"), f.contents);
    assert.equal((await statFusePath(f.backing, "/s")).ino, f.original.ino);
    await assert.rejects(statFusePath(f.backing, "/s~"), { code: "ENOENT" });
    assert.deepEqual(f.counters(), { references: 0, handles: 0, readBytes: 0, publishedBytes: 0, publications: 0 });
  } finally { await f.backing.destroy(); }
});

for (const failure of ["cancel", "read", "simple-slot-race", "numbered-slot-race"]) {
  test(`same-file backup preserves the source and releases resources on ${failure}`, async () => {
    const f = await fixture();
    const numbered = failure === "numbered-slot-race";
    const backup = numbered ? "/s.~1~" : "/s~";
    const reason = new Error("stop copying");
    let intercepted = false;
    const read = f.context.fs.read;
    f.context.fs.read = async (...args) => {
      if (args[2] === 65536n) {
        intercepted = true;
        if (failure === "cancel") f.controller.abort(reason);
        else if (failure === "read") throw new FsError("EIO");
        else await writeFuseFile(f.backing, backup, Uint8Array.of(9));
      }
      return read(...args);
    };
    try {
      const context = { ...f.context, args: ["--force", `--backup=${numbered ? "numbered" : "simple"}`, "/s", "/s"] };
      const task = Promise.resolve(createCpCommand().execute(context));
      if (failure === "cancel") await assert.rejects(task, error => error === reason);
      else {
        assert.equal((await task).exitCode, 1);
        if (failure === "read") assert.match(f.diagnostic(), /EIO/);
      }
      assert.equal(intercepted, true);
      assert.deepEqual(await readFuseFile(f.backing, "/s"), f.contents);
      assert.equal((await statFusePath(f.backing, "/s")).ino, f.original.ino);
      if (failure.endsWith("slot-race")) assert.deepEqual(await readFuseFile(f.backing, backup), Uint8Array.of(9));
      else await assert.rejects(statFusePath(f.backing, backup), { code: "ENOENT" });
      assert.equal(f.counters().references, 0);
      assert.equal(f.counters().handles, 0);
      assert.equal(f.counters().publications, 1);
    } finally { await f.backing.destroy(); }
  });
}
