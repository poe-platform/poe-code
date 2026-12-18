import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource, type CommandContext, type FuseFileSystem } from "safe-bash-contracts";
import { createFindCommand } from "./index.js";

async function run(fs: FuseFileSystem, args: string[], options: Partial<CommandContext> = {}) {
  let stdout = "", stderr = "";
  const result = await createFindCommand().execute({
    command: "find", args, cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write(bytes) { assert.ok(bytes.length <= 4096); stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    ...options,
  });
  return { ...result, stdout, stderr };
}

test("printf numeric owners request leaf metadata and preserve distinct and zero ids", async t => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/input");
  for (const name of ["a", "zero"]) await writeFuseFile(fs, `/input/${name}`, new Uint8Array());
  const lookup = fs.lookup.bind(fs);
  const observed = t.mock.method(fs, "lookup", async (...args: Parameters<typeof lookup>) => {
    const entry = await lookup(...args);
    const zero = new TextDecoder().decode(args[1]) === "zero";
    return { ...entry, attr: { ...entry.attr, uid: zero ? 0 : 7, gid: zero ? 0 : 8 } };
  });
  const forget = t.mock.method(fs, "forget");
  t.mock.method(fs, "open", async () => assert.fail("printf ownership must not read file contents"));
  assert.deepEqual(await run(fs, ["/input", "-mindepth", "1", "-printf", "%U %G %f\\n"]),
    { exitCode: 0, stdout: "7 8 a\n0 0 zero\n", stderr: "" });
  assert.equal(forget.mock.callCount(), observed.mock.callCount());
});

for (const [directive, field] of [["U", "uid"], ["G", "gid"]] as const) {
  test(`printf %${directive} reports unavailable metadata and continues`, async t => {
    const fs = createMemoryFuseFileSystem();
    for (const name of ["missing", "present"]) await writeFuseFile(fs, `/${name}`, new Uint8Array());
    const lookup = fs.lookup.bind(fs);
    const observed = t.mock.method(fs, "lookup", async (...args: Parameters<typeof lookup>) => {
      const entry = await lookup(...args);
      const attr = { ...entry.attr, uid: 7, gid: 8 };
      if (new TextDecoder().decode(args[1]) === "missing") Reflect.deleteProperty(attr, field);
      return { ...entry, attr };
    });
    const forget = t.mock.method(fs, "forget");
    let held = 0;
    const result = await run(fs, ["/missing", "/present", "-printf", `%${directive} %f\\n`], {
      memoryBudget: { reserve(bytes) { held += bytes; return () => { held -= bytes; }; } },
    });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, `${field === "uid" ? 7 : 8} present\n`);
    assert.ok(result.stderr.includes(`${field} unavailable`), result.stderr);
    assert.equal(held, 0);
    assert.equal(forget.mock.callCount(), observed.mock.callCount());
  });
}

for (const failure of ["output", "cancellation"] as const) {
  test(`printf numeric owners release memory and metadata after ${failure}`, async t => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/a", new Uint8Array());
    const lookup = t.mock.method(fs, "lookup");
    const forget = t.mock.method(fs, "forget");
    const controller = new AbortController();
    const reason = new Error("stop ownership output");
    let held = 0, writes = 0;
    const result = run(fs, ["/a", "-printf", "%8192U %G\\n"], {
      signal: controller.signal,
      memoryBudget: { reserve(bytes) { held += bytes; return () => { held -= bytes; }; } },
      stdout: { async write(bytes) {
        writes++;
        assert.ok(bytes.length <= 4096);
        if (failure === "cancellation") controller.abort(reason);
        else throw reason;
      } },
    });
    if (failure === "cancellation") await assert.rejects(result, error => error === reason);
    else assert.equal((await result).exitCode, 1);
    assert.equal(writes, 1);
    assert.equal(held, 0);
    assert.equal(forget.mock.callCount(), lookup.mock.callCount());
  });
}

// GNU find ownership fields use string formatting, including ignored zero padding.
test("printf numeric owners apply width and precision as strings", async t => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a", new Uint8Array());
  const lookup = fs.lookup.bind(fs);
  t.mock.method(fs, "lookup", async (...args: Parameters<typeof lookup>) => {
    const entry = await lookup(...args);
    return { ...entry, attr: { ...entry.attr, uid: 123, gid: 45 } };
  });
  assert.deepEqual(await run(fs, ["/a", "-printf", "[%05U][%-5G][%5.2U][%.0G][%f]"]),
    { exitCode: 0, stdout: "[  123][45   ][   12][][a]", stderr: "" });
});
