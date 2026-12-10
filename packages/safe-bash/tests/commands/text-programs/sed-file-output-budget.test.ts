import { mkdirFusePath, readFuseFile, renameFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { Shell, ShellLimitError } from "../../../src/shell/index.js";
import { textProgramCommands } from "../../../src/commands/text-programs/index.js";
import { sedCommand } from "../../../src/commands/text-programs/sed.js";
import { runVirtual } from "./helpers.js";
import { agentCommands } from "../../../src/plugins/index.js";

for (const option of ["--in-place=.bak", "--in-place", "--in-place="]) {
  test(`sed ${option} edits named files with GNU optional suffix semantics`, async () => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/work");
    await writeFuseFile(fs, "/work/input", Buffer.from("old\n"));
    await writeFuseFile(fs, "/work/second", Buffer.from("old again\n"));
    const shell = new Shell({ fs: fs, cwd: "/work" }).use(agentCommands());
    const result = await shell.exec(`sed ${option} 's/old/new/' input second`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    for (const [file, before, after] of [["input", "old\n", "new\n"], ["second", "old again\n", "new again\n"]]) {
      assert.equal(Buffer.from(await readFuseFile(fs, `/work/${file}`)).toString(), after);
      if (option === "--in-place=.bak") {
        assert.equal(Buffer.from(await readFuseFile(fs, `/work/${file}.bak`)).toString(), before);
      } else {
        await assert.rejects(readFuseFile(fs, `/work/${file}.bak`), { code: "ENOENT" });
      }
    }
  });
}

function fixture(maxOutputBytes: number) {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs: fs, limits: { maxOutputBytes } }).use(textProgramCommands({ maxBufferBytes: 64 }));
  return { fs, shell };
}

const outputLimit = (error: unknown): boolean => error instanceof ShellLimitError && error.message.includes("maxOutputBytes");

for (const program of ["w /out", "s/a/b/w /out"]) {
  test(`sed ${program} admits exactly the shared output budget`, async () => {
    const { fs, shell } = fixture(8);
    const result = await shell.exec(`sed -n '${program}'`, { stdin: "abc\nabc\n" });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, "");
    assert.equal((await readFuseFile(fs, "/out")).length, 8);
  });

  test(`sed ${program} rejects before an over-budget write and closes its input`, async () => {
    const { fs, shell } = fixture(8);
    const original = fs.write!.bind(fs);
    let writes = 0, closed = false;
    fs.write = async (...args) => { writes++; return original(...args); };
    const stdin = (async function* () {
      try { for (let index = 0; index < 3; index++) yield Buffer.from("abc\n"); }
      finally { closed = true; }
    })();
    await assert.rejects(shell.exec(`sed -n '${program}'`, { stdin }), outputLimit);
    assert.equal(writes, 2);
    assert.equal(closed, true);
    assert.equal((await readFuseFile(fs, "/out")).length, 8);
  });
}

test("sed file destinations share capacity and retain eager empty truncation", async () => {
  const { fs, shell } = fixture(4);
  await writeFuseFile(fs, "/second", Buffer.from("old"));
  await assert.rejects(shell.exec("sed -n -e 'w /first' -e 'w /second'", { stdin: "abc\n" }), outputLimit);
  assert.equal(Buffer.from(await readFuseFile(fs, "/first")).toString(), "abc\n");
  assert.equal((await readFuseFile(fs, "/second")).length, 0);
});

test("sed stdout and file writes consume the same capacity in execution order", async () => {
  const { fs, shell } = fixture(4);
  await assert.rejects(shell.exec("sed -n -e p -e 'w /out'", { stdin: "abc\n" }), outputLimit);
  assert.equal((await readFuseFile(fs, "/out")).length, 0);
});

test("sed zero-byte output preparation still creates and truncates at zero capacity", async () => {
  const { fs, shell } = fixture(0);
  await writeFuseFile(fs, "/out", Buffer.from("old"));
  const result = await shell.exec("sed -n -e 'w /out' -e 'w /new'", { stdin: "" });
  assert.equal(result.exitCode, 0);
  assert.equal((await readFuseFile(fs, "/out")).length, 0);
  assert.equal((await readFuseFile(fs, "/new")).length, 0);
});

test("sed in-place replacements share capacity across files without partial replacement", async () => {
  const { fs, shell } = fixture(4);
  await writeFuseFile(fs, "/one", Buffer.from("abc\n"));
  await writeFuseFile(fs, "/two", Buffer.from("abc\n"));
  await assert.rejects(shell.exec("sed -i 's/a/b/' /one /two"), outputLimit);
  assert.equal(Buffer.from(await readFuseFile(fs, "/one")).toString(), "bbc\n");
  assert.equal(Buffer.from(await readFuseFile(fs, "/two")).toString(), "abc\n");
});

test("sed in-place output admits exact capacity with atomic backup snapshots", async () => {
  const { fs, shell } = fixture(8);
  for (const path of ["/one", "/two"]) await writeFuseFile(fs, path, Buffer.from("abc\n"));
  const result = await shell.exec("sed -i.bak 's/a/b/' /one /two");
  assert.equal(result.exitCode, 0);
  for (const path of ["/one", "/two"]) {
    assert.equal(Buffer.from(await readFuseFile(fs, path)).toString(), "bbc\n");
    assert.equal(Buffer.from(await readFuseFile(fs, path + ".bak")).toString(), "abc\n");
  }
});

for (const flag of ["", "-u"]) test(`sed ${flag} in-place output and explicit file output share capacity`, async () => {
  const { fs, shell } = fixture(4);
  await writeFuseFile(fs, "/input", Buffer.from("abc\n"));
  await assert.rejects(shell.exec(`sed ${flag} -i -e 's/a/b/' -e 'w /out' /input`), outputLimit);
  assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString(), flag ? "bbc\n" : "");
  assert.equal(Buffer.from(await readFuseFile(fs, "/input")).toString(), flag ? "abc\n" : "bbc\n");
});

for (const flag of ["", "-u"]) test(`sed ${flag} script reads observe only flushed file output`, async () => {
  const { fs, shell } = fixture(8);
  const result = await shell.exec(`sed ${flag} -n -e 'w /out' -e 'r /out'`, { stdin: "abc\n" });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, flag ? "abc\n" : "");
  assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString(), "abc\n");
});

test("sed direct command hosts retain their existing host-owned limits", async () => {
  const result = await runVirtual("sed", { args: ["-n", "w out"], stdin: "abc\nabc\nabc\n" }, { maxBufferBytes: 8 });
  assert.equal(result.exitCode, 0);
  assert.equal(result.files.out!.length, 12);
});

test("sed direct file output preserves raw unterminated records", async () => {
  const { fs, shell } = fixture(3);
  const result = await shell.exec("sed -n 'w /out'", { stdin: Uint8Array.of(0, 255) });
  assert.equal(result.exitCode, 0);
  assert.deepEqual(await readFuseFile(fs, "/out"), Uint8Array.of(0, 255));
});

test("sed failed write is not retried and preserves its completed prefix", async () => {
  const { fs, shell } = fixture(1024);
  const failure = new Error("injected write failure");
  const errors: unknown[] = [];
  const original = fs.write!.bind(fs);
  let writes = 0, closed = false;
  fs.write = async (...args) => {
    if (++writes === 2) throw failure;
    return original(...args);
  };
  const stdin = (async function* () {
    try { for (let index = 0; index < 3; index++) yield Buffer.from("abc\n"); }
    finally { closed = true; }
  })();
  const result = await shell.exec("sed -n 'w /out'", { stdin, onInternalError(error) { errors.push(error); } });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stderr, "sed: internal error\n");
  assert.equal(errors.length, 1);
  assert.equal(errors[0], failure);
  assert.equal(writes, 2);
  assert.equal(closed, true);
  assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString(), "abc\n");
});

test("sed command keeps its admitted write lifetime after Shell cancellation", async () => {
  const { fs, shell } = fixture(8);
  const controller = new AbortController();
  let entered!: () => void, release!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  let writes = 0, commandSettled = false, writerSettled = false;
  let commandDone: Promise<void> | undefined;
  const definition = sedCommand({ maxBufferBytes: 64 });
  shell.use({ name: "observe-sed-command-lifetime", setup(host) {
    host.commands.register({ ...definition, execute(context) {
      const work = Promise.resolve(definition.execute(context));
      commandDone = work.then(() => { commandSettled = true; }, () => { commandSettled = true; });
      return work;
    } }, { replace: true });
  } });
  fs.write = async (_ino, _fh, _offset, _bytes, options) => {
    writes++;
    entered();
    try { await gate; options!.signal!.throwIfAborted(); }
    finally { writerSettled = true; }
    return _bytes.length;
  };
  const running = shell.exec("sed -n 'w /out'", { stdin: "abc\nabc\n", signal: controller.signal });
  const result = running.then(() => ({ rejected: false, reason: undefined }), reason => ({ rejected: true, reason }));
  try {
    await started;
    controller.abort(false);
    await new Promise<void>(resolve => { setImmediate(resolve); });
    // The Shell may stop waiting for opaque host work, but the underlying
    // command must not release its input or continue while this write is live.
    assert.equal(commandSettled, false);
    assert.equal(writerSettled, false);
  } finally { release(); }
  assert.deepEqual(await result, { rejected: true, reason: false });
  await commandDone;
  assert.equal(commandSettled, true);
  assert.equal(writerSettled, true);
  assert.equal(writes, 1);
});

for (const reason of [null, false, 0, ""]) {
  test(`sed file output preserves falsey cancellation and input cleanup: ${JSON.stringify(reason)}`, async () => {
    const { fs, shell } = fixture(16);
    const controller = new AbortController();
    const original = fs.write!.bind(fs);
    let writes = 0, closed = false;
    fs.write = async (...args) => {
      if (++writes === 2) { controller.abort(reason); args[4]!.signal!.throwIfAborted(); }
      return original(...args);
    };
    const stdin = (async function* () {
      try { for (let index = 0; index < 3; index++) yield Buffer.from("abc\n"); }
      finally { closed = true; }
    })();
    await assert.rejects(shell.exec("sed -n 'w /out'", { stdin, signal: controller.signal }), error => Object.is(error, reason));
    assert.equal(writes, 2);
    assert.equal(closed, true);
    assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString(), "abc\n");
  });
}

test("sed w retains one positioned output handle without requiring append", async () => {
  const { fs, shell } = fixture(32);
  delete fs.append;
  const create = fs.create!.bind(fs);
  let creates = 0;
  fs.create = async (...args) => { creates++; return create(...args); };
  try {
    const result = await shell.exec("sed -un 'w /out'", { stdin: "abc\ndef\n" });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString(), "abc\ndef\n");
    assert.equal(creates, 1);
  } finally { await shell.dispose(); }
});

test("sed w keeps its acquired output inode when the destination name is replaced", async () => {
  const { fs, shell } = fixture(32);
  const backing = { ...fs };
  const write = fs.write!.bind(fs);
  let writes = 0;
  fs.write = async (...args) => {
    const count = await write(...args);
    if (++writes === 1) {
      await renameFusePath(fs, "/out", "/retained");
      await writeFuseFile(backing, "/out", Buffer.from("replacement"));
    }
    return count;
  };
  try {
    const result = await shell.exec("sed -un 'w /out'", { stdin: "abc\ndef\n" });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(Buffer.from(await readFuseFile(fs, "/retained")).toString(), "abc\ndef\n");
    assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString(), "replacement");
    assert.equal(writes, 2);
  } finally { await shell.dispose(); }
});
