import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { FsError, toByteSource, type CommandContext, type FuseFileSystem } from "safe-bash-contracts";
import { createFindCommand } from "./index.js";

async function run(args: string[], options: Partial<CommandContext> = {}) {
  const fs = options.fs ?? createMemoryFuseFileSystem();
  if (!options.fs) await writeFuseFile(fs, "/a", new Uint8Array());
  const chunks: Uint8Array[] = [];
  let stderr = "";
  try {
    const result = await createFindCommand().execute({
      command: "find", args, cwd: "/", env: {}, fs, stdin: toByteSource(""),
      signal: new AbortController().signal,
      stdout: { async write(bytes) { chunks.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      ...options,
    });
    return { ...result, stdout: Buffer.concat(chunks), stderr };
  } finally { if (!options.fs) await fs.destroy(); }
}

// GNU findutils 4.9.0, Starting points: NUL records replace command-line roots;
// empty input visits nothing, and a final nonempty unterminated record is valid.
for (const input of ["/a\0", "/a", ""]) test(`find reads stdin roots ${JSON.stringify(input)}`, async () => {
  const result = await run(["-files0-from", "-", "-maxdepth", "0", "-print"], { stdin: toByteSource(input) });
  assert.deepEqual(result, { exitCode: 0, stdout: Buffer.from(input ? "/a\n" : ""), stderr: "" });
});

test("find preserves split UTF-8, newline-bearing and duplicate roots from a virtual file", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/é\nline", new Uint8Array());
  const bytes = Buffer.from("/é\nline\0/é\nline\0");
  await writeFuseFile(fs, "/roots", bytes);
  for (const source of ["-", "/roots"]) {
    const result = await run(["-files0-from", source, "-maxdepth", "0", "-print0"], {
      fs, stdin: (async function* () { for (const byte of bytes) yield Uint8Array.of(byte); })(),
    });
    assert.deepEqual(result, { exitCode: 0, stdout: bytes, stderr: "" });
  }
});

test("find diagnoses empty records and still visits subsequent roots", async () => {
  const result = await run(["-files0-from", "-", "-maxdepth", "0"], { stdin: toByteSource("\0/a\0\0") });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout.toString(), "/a\n");
  assert.match(result.stderr, /zero-length/);
});

for (const args of [["/a", "-files0-from", "-"], ["-files0-from"], ["-files0-from", "-", "-unsupported"]]) {
  test(`find rejects invalid files0 arguments before input: ${args.join(" ")}`, async () => {
    let reads = 0;
    const result = await run(args, { stdin: (async function* () { reads++; yield Buffer.from("/a\0"); })() });
    assert.notEqual(result.exitCode, 0);
    assert.equal(reads, 0);
    assert.equal(result.stdout.length, 0);
  });
}

for (const source of ["-", "/roots"]) test(`find -quit closes ${source} without reading another chunk`, async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/a", new Uint8Array());
  await writeFuseFile(fs, "/roots", Buffer.from("/a\0"));
  const read = t.mock.method(fs, "read");
  const release = t.mock.method(fs, "release");
  let closed = false;
  const calls: string[][] = [];
  const result = await run(["-files0-from", source, "-exec", "probe", "{}", "+", "-quit"], {
    fs, stdin: (async function* () {
      try { yield Buffer.from("/a\0"); assert.fail("read after quit"); }
      finally { closed = true; }
    })(),
    async invoke(command, args) { calls.push([command, ...args]); return { exitCode: 0 }; },
  });
  assert.deepEqual(result, { exitCode: 0, stdout: Buffer.alloc(0), stderr: "" });
  assert.deepEqual(calls, [["probe", "/a"]]);
  if (source === "-") assert.equal(closed, true);
  else { assert.equal(read.mock.callCount(), 1); assert.equal(release.mock.callCount(), 1); }
});

for (const outcome of ["input limit", "memory limit", "cancel", "output error"] as const) {
  test(`find closes input and releases memory on ${outcome}`, async () => {
    const controller = new AbortController();
    const reason = new Error(outcome);
    let closed = false, reading = false, held = 0;
    const options: Partial<CommandContext> = {
      signal: controller.signal,
      stdin: (async function* () {
        reading = true;
        try {
          yield Buffer.from(outcome === "input limit" || outcome === "memory limit" ? "/aa" : "/a\0");
          if (outcome === "cancel") controller.abort(reason);
          yield Buffer.from("a");
        } finally { closed = true; }
      })(),
      inputBudget: { maxBytes: 3, check(bytes) { if (bytes > 3) throw new FsError("EFBIG"); } },
      memoryBudget: { reserve(bytes) {
        if (reading && outcome === "memory limit") throw reason;
        held += bytes;
        return () => { held -= bytes; };
      } },
      ...(outcome === "output error" ? { stdout: { async write() { throw new FsError("EPIPE"); } } } : {}),
    };
    if (outcome === "memory limit" || outcome === "cancel") {
      await assert.rejects(run(["-files0-from", "-", "-maxdepth", "0", "-print"], options), error => error === reason);
    } else {
      const result = await run(["-files0-from", "-", "-maxdepth", "0", "-print"], options);
      assert.notEqual(result.exitCode, 0);
    }
    assert.equal(closed, true);
    assert.equal(held, 0);
  });
}

test("find preserves non-UTF-8 roots from stdin and a virtual file", async t => {
  const backing = createMemoryFuseFileSystem();
  t.after(() => backing.destroy());
  await writeFuseFile(backing, "/a", new Uint8Array());
  const root = Buffer.from([47, 255]);
  await writeFuseFile(backing, "/roots", Buffer.concat([root, Buffer.from([0])]));
  const fs: FuseFileSystem = { ...backing, lookup(parent, name, options) {
    return backing.lookup(parent, name.length === 1 && name[0] === 255 ? Buffer.from("a") : name, options);
  } };
  for (const source of ["-", "/roots"]) {
    const result = await run(["-files0-from", source, "-maxdepth", "0", "-print0"], {
      fs, stdin: toByteSource(Buffer.concat([root, Buffer.from([0])])),
    });
    assert.deepEqual(result, { exitCode: 0, stdout: Buffer.concat([root, Buffer.from([0])]), stderr: "" });
  }
});

test("find admits incomplete record storage before buffering it", async () => {
  let started = false, closed = false, held = 0;
  const reason = new Error("record admission denied");
  await assert.rejects(run(["-files0-from", "-"], {
    stdin: (async function* () {
      started = true;
      try { yield Buffer.from("/a"); assert.fail("read past denied record"); }
      finally { closed = true; }
    })(),
    memoryBudget: { reserve(bytes) {
      if (started && bytes > 2) throw reason;
      held += bytes;
      return () => { held -= bytes; };
    } },
  }), error => error === reason);
  assert.equal(closed, true);
  assert.equal(held, 0);
});

test("find releases successful stream memory without retaining previous roots", async () => {
  let held = 0, peak = 0;
  const result = await run(["-files0-from", "-", "-maxdepth", "0", "-false"], {
    stdin: (async function* () { for (let index = 0; index < 100; index++) yield Buffer.from("/a\0"); })(),
    memoryBudget: { reserve(bytes) {
      held += bytes;
      peak = Math.max(peak, held);
      return () => { held -= bytes; };
    } },
  });
  assert.deepEqual(result, { exitCode: 0, stdout: Buffer.alloc(0), stderr: "" });
  assert.equal(held, 0);
  assert.ok(peak < 10000, `retained ${peak} bytes`);
});

test("find closes the virtual source file when its input limit is exceeded", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/roots", Buffer.from("/a\0/a\0"));
  const release = t.mock.method(fs, "release");
  const result = await run(["-files0-from", "/roots"], {
    fs, inputBudget: { maxBytes: 3, check(bytes) { if (bytes > 3) throw new FsError("EFBIG"); } },
  });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /EFBIG/);
  assert.equal(result.stdout.length, 0);
  assert.equal(release.mock.callCount(), 1);
});
