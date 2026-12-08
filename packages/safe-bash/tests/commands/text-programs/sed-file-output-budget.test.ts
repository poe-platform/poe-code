import assert from "node:assert/strict";
import test from "node:test";
import { MemoryFileSystem } from "../../../src/fs/memory/index.js";
import { Shell, ShellLimitError } from "../../../src/shell/index.js";
import { textProgramCommands } from "../../../src/commands/text-programs/index.js";
import { sedCommand } from "../../../src/commands/text-programs/sed.js";
import { runVirtual } from "./helpers.js";
import { agentCommands } from "../../../src/plugins/index.js";

for (const option of ["--in-place=.bak", "--in-place", "--in-place="]) {
  test(`sed ${option} edits named files with GNU optional suffix semantics`, async () => {
    const fs = new MemoryFileSystem();
    await fs.mkdir("/work");
    await fs.writeFile("/work/input", Buffer.from("old\n"));
    await fs.writeFile("/work/second", Buffer.from("old again\n"));
    const shell = new Shell({ fs: fs.fuse!, cwd: "/work" }).use(agentCommands());
    const result = await shell.exec(`sed ${option} 's/old/new/' input second`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    for (const [file, before, after] of [["input", "old\n", "new\n"], ["second", "old again\n", "new again\n"]]) {
      assert.equal(Buffer.from(await fs.readFile(`/work/${file}`)).toString(), after);
      if (option === "--in-place=.bak") {
        assert.equal(Buffer.from(await fs.readFile(`/work/${file}.bak`)).toString(), before);
      } else {
        await assert.rejects(fs.readFile(`/work/${file}.bak`), { code: "ENOENT" });
      }
    }
  });
}

function fixture(maxOutputBytes: number) {
  const fs = new MemoryFileSystem();
  const shell = new Shell({ fs: fs.fuse!, limits: { maxOutputBytes } }).use(textProgramCommands({ maxBufferBytes: 64 }));
  return { fs, shell };
}

const outputLimit = (error: unknown): boolean => error instanceof ShellLimitError && error.message.includes("maxOutputBytes");

for (const program of ["w /out", "s/a/b/w /out"]) {
  test(`sed ${program} admits exactly the shared output budget`, async () => {
    const { fs, shell } = fixture(8);
    const result = await shell.exec(`sed -n '${program}'`, { stdin: "abc\nabc\n" });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, "");
    assert.equal((await fs.readFile("/out")).length, 8);
  });

  test(`sed ${program} rejects before an over-budget write and closes its input`, async () => {
    const { fs, shell } = fixture(8);
    const original = fs.fuse!.write!.bind(fs.fuse!);
    let writes = 0, closed = false;
    fs.fuse!.write = async (...args) => { writes++; return original(...args); };
    const stdin = (async function* () {
      try { for (let index = 0; index < 3; index++) yield Buffer.from("abc\n"); }
      finally { closed = true; }
    })();
    await assert.rejects(shell.exec(`sed -n '${program}'`, { stdin }), outputLimit);
    assert.equal(writes, 2);
    assert.equal(closed, true);
    assert.equal((await fs.readFile("/out")).length, 8);
  });
}

test("sed file destinations share capacity and retain eager empty truncation", async () => {
  const { fs, shell } = fixture(4);
  await fs.writeFile("/second", Buffer.from("old"));
  await assert.rejects(shell.exec("sed -n -e 'w /first' -e 'w /second'", { stdin: "abc\n" }), outputLimit);
  assert.equal(Buffer.from(await fs.readFile("/first")).toString(), "abc\n");
  assert.equal((await fs.readFile("/second")).length, 0);
});

test("sed stdout and file writes consume the same capacity in execution order", async () => {
  const { fs, shell } = fixture(4);
  await assert.rejects(shell.exec("sed -n -e p -e 'w /out'", { stdin: "abc\n" }), outputLimit);
  assert.equal((await fs.readFile("/out")).length, 0);
});

test("sed zero-byte output preparation still creates and truncates at zero capacity", async () => {
  const { fs, shell } = fixture(0);
  await fs.writeFile("/out", Buffer.from("old"));
  const result = await shell.exec("sed -n -e 'w /out' -e 'w /new'", { stdin: "" });
  assert.equal(result.exitCode, 0);
  assert.equal((await fs.readFile("/out")).length, 0);
  assert.equal((await fs.readFile("/new")).length, 0);
});

test("sed in-place replacements share capacity across files without partial replacement", async () => {
  const { fs, shell } = fixture(4);
  await fs.writeFile("/one", Buffer.from("abc\n"));
  await fs.writeFile("/two", Buffer.from("abc\n"));
  await assert.rejects(shell.exec("sed -i 's/a/b/' /one /two"), outputLimit);
  assert.equal(Buffer.from(await fs.readFile("/one")).toString(), "bbc\n");
  assert.equal(Buffer.from(await fs.readFile("/two")).toString(), "abc\n");
});

test("sed in-place output admits exact capacity and preserves backup-before-replacement semantics", async () => {
  const { fs, shell } = fixture(8);
  for (const path of ["/one", "/two"]) await fs.writeFile(path, Buffer.from("abc\n"));
  const result = await shell.exec("sed -i.bak 's/a/b/' /one /two");
  assert.equal(result.exitCode, 0);
  for (const path of ["/one", "/two"]) {
    assert.equal(Buffer.from(await fs.readFile(path)).toString(), "bbc\n");
    assert.equal(Buffer.from(await fs.readFile(path + ".bak")).toString(), "abc\n");
  }
});

for (const flag of ["", "-u"]) test(`sed ${flag} in-place output and explicit file output share capacity`, async () => {
  const { fs, shell } = fixture(4);
  await fs.writeFile("/input", Buffer.from("abc\n"));
  await assert.rejects(shell.exec(`sed ${flag} -i -e 's/a/b/' -e 'w /out' /input`), outputLimit);
  assert.equal(Buffer.from(await fs.readFile("/out")).toString(), flag ? "bbc\n" : "");
  assert.equal(Buffer.from(await fs.readFile("/input")).toString(), flag ? "abc\n" : "bbc\n");
});

for (const flag of ["", "-u"]) test(`sed ${flag} script reads observe only flushed file output`, async () => {
  const { fs, shell } = fixture(8);
  const result = await shell.exec(`sed ${flag} -n -e 'w /out' -e 'r /out'`, { stdin: "abc\n" });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, flag ? "abc\n" : "");
  assert.equal(Buffer.from(await fs.readFile("/out")).toString(), "abc\n");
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
  assert.deepEqual(await fs.readFile("/out"), Uint8Array.of(0, 255));
});

test("sed failed write is not retried and preserves its completed prefix", async () => {
  const { fs, shell } = fixture(1024);
  const failure = new Error("injected write failure");
  const errors: unknown[] = [];
  const original = fs.fuse!.write!.bind(fs.fuse!);
  let writes = 0, closed = false;
  fs.fuse!.write = async (...args) => {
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
  assert.equal(Buffer.from(await fs.readFile("/out")).toString(), "abc\n");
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
  fs.fuse!.write = async (_ino, _fh, _offset, _bytes, options) => {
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
    const original = fs.fuse!.write!.bind(fs.fuse!);
    let writes = 0, closed = false;
    fs.fuse!.write = async (...args) => {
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
    assert.equal(Buffer.from(await fs.readFile("/out")).toString(), "abc\n");
  });
}

test("sed w retains one positioned output handle without requiring append", async () => {
  const { fs, shell } = fixture(32);
  delete fs.fuse!.append;
  const create = fs.fuse!.create!.bind(fs.fuse!);
  let creates = 0;
  fs.fuse!.create = async (...args) => { creates++; return create(...args); };
  try {
    const result = await shell.exec("sed -un 'w /out'", { stdin: "abc\ndef\n" });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(Buffer.from(await fs.readFile("/out")).toString(), "abc\ndef\n");
    assert.equal(creates, 1);
  } finally { await shell.dispose(); }
});

test("sed w keeps its acquired output inode when the destination name is replaced", async () => {
  const { fs, shell } = fixture(32);
  const write = fs.fuse!.write!.bind(fs.fuse!);
  let writes = 0;
  fs.fuse!.write = async (...args) => {
    const count = await write(...args);
    if (++writes === 1) {
      await fs.rename("/out", "/retained");
      await fs.writeFile("/out", Buffer.from("replacement"));
    }
    return count;
  };
  try {
    const result = await shell.exec("sed -un 'w /out'", { stdin: "abc\ndef\n" });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(Buffer.from(await fs.readFile("/retained")).toString(), "abc\ndef\n");
    assert.equal(Buffer.from(await fs.readFile("/out")).toString(), "replacement");
    assert.equal(writes, 2);
  } finally { await shell.dispose(); }
});
