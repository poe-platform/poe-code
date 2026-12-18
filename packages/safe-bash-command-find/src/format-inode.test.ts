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

// GNU findutils 4.9.0 Location Directives: %i, %D and %n use decimal stat
// metadata, rendered as strings. Opaque retained inode tokens are not display IDs.
test("printf inode, device and links fetch leaf metadata and preserve bigint values", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await mkdirFusePath(fs, "/input");
  for (const name of ["a", "b", "c", "zero"]) await writeFuseFile(fs, `/input/${name}`, new Uint8Array());
  const domains = [{}, {}];
  const lookup = fs.lookup.bind(fs);
  const observed = t.mock.method(fs, "lookup", async (...args: Parameters<typeof lookup>) => {
    const entry = await lookup(...args);
    const name = new TextDecoder().decode(args[1]);
    const values = name === "zero" ? [0n, 0n, 0n] : name === "a" ? [42n, 3n, 2n] : [9007199254740993n, 9007199254740995n, 9007199254740997n];
    return { ...entry, attr: { ...entry.attr, ino: values[0]!, dev: values[1]!, nlink: values[2]!, identityDomain: domains[name === "c" ? 1 : 0]! } };
  });
  const forget = t.mock.method(fs, "forget");
  t.mock.method(fs, "open", async () => assert.fail("printf must not open file contents"));
  assert.deepEqual(await run(fs, ["/input", "-mindepth", "1", "-printf", "%i %D %n %f\\n"]), {
    exitCode: 0,
    stdout: "42 3 2 a\n9007199254740993 9007199254740995 9007199254740997 b\n9007199254740993 9007199254740995 9007199254740997 c\n0 0 0 zero\n",
    stderr: "",
  });
  assert.equal(forget.mock.callCount(), observed.mock.callCount());
});

for (const [directive, field] of [["i", "ino"], ["D", "dev"], ["n", "nlink"]] as const) {
  test(`printf %${directive} diagnoses missing display metadata and continues`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    for (const name of ["missing", "present"]) await writeFuseFile(fs, `/${name}`, new Uint8Array());
    const lookup = fs.lookup.bind(fs);
    t.mock.method(fs, "lookup", async (...args: Parameters<typeof lookup>) => {
      const entry = await lookup(...args);
      const attr = { ...entry.attr, ino: 42n, dev: 3n, nlink: 2n };
      Reflect.deleteProperty(attr, "identityDomain");
      if (new TextDecoder().decode(args[1]) === "missing") Reflect.deleteProperty(attr, field);
      return { ...entry, attr };
    });
    let held = 0;
    const result = await run(fs, ["/missing", "/present", "-printf", `%${directive} %f\\n`], {
      memoryBudget: { reserve(bytes) { held += bytes; return () => { held -= bytes; }; } },
    });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, `${{ ino: 42, dev: 3, nlink: 2 }[field]} present\n`);
    assert.ok(result.stderr.includes(`${field} unavailable`), result.stderr);
    assert.equal(held, 0);
  });
}

test("printf inode fields use string width and precision", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/a", new Uint8Array());
  const lookup = fs.lookup.bind(fs);
  t.mock.method(fs, "lookup", async (...args: Parameters<typeof lookup>) => {
    const entry = await lookup(...args);
    return { ...entry, attr: { ...entry.attr, ino: 42n, dev: 3n, nlink: 2n } };
  });
  assert.deepEqual(await run(fs, ["/a", "-printf", "%05i|%-4D|%+3n|%4.1i|%.0D"]),
    { exitCode: 0, stdout: "   42|3   |  2|   4|", stderr: "" });
});

for (const failure of ["output", "cancellation"] as const) {
  test(`printf inode fields release retained metadata and memory after ${failure}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/a", new Uint8Array());
    const lookup = t.mock.method(fs, "lookup");
    const forget = t.mock.method(fs, "forget");
    const controller = new AbortController();
    const reason = new Error("stop inode output");
    let held = 0, writes = 0;
    const result = run(fs, ["/a", "-printf", "%i %D %n\\n"], {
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
