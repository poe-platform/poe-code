import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { createFindCommand } from "./index.js";

async function run(fs: CommandContext["fs"], args: string[], options: Partial<CommandContext> = {}) {
  let stdout = "", stderr = "";
  const result = await createFindCommand().execute({
    command: "find", args, cwd: "/", env: {}, fs, stdin: toByteSource(""),
    signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }, ...options,
  });
  return { ...result, stdout, stderr };
}

// GNU findutils 4.9.0, Symbolic Links: -follow changes traversal globally,
// but reference predicates retain the follow policy at their argument position.
test("find -follow follows root and nested links like -L, including tests before the option", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await mkdirFusePath(fs, "/tree");
  await writeFuseFile(fs, "/a", new Uint8Array());
  await symlinkFusePath(fs, "/a", "/l");
  await symlinkFusePath(fs, "/a", "/tree/file");
  await symlinkFusePath(fs, "/tree", "/directory");
  await symlinkFusePath(fs, "/missing", "/tree/dangling");
  for (const [roots, predicate, stdout] of [
    [["/l"], ["-type", "f"], "/l\n"],
    [["/directory"], ["-type", "f"], "/directory/file\n"],
    [["/tree"], ["-type", "l"], "/tree/dangling\n"],
    [["/tree"], ["-xtype", "l"], "/tree/dangling\n/tree/file\n"],
    [["/tree"], ["-lname", "*"], "/tree/dangling\n"],
  ] as const) {
    for (const args of [[...roots, "-follow", ...predicate], [...roots, ...predicate, "-follow"], ["-L", ...roots, ...predicate]]) {
      assert.deepEqual(await run(fs, args), { exitCode: 0, stdout, stderr: "" });
    }
  }
  assert.deepEqual(await run(fs, ["/l", "-true", "-o", "-follow"]), { exitCode: 0, stdout: "/l\n", stderr: "" });
});

for (const predicate of ["-newer", "-anewer", "-cnewer", "-newermB", "-samefile"]) {
  test(`find ${predicate} snapshots the same reference separately before and after -follow`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/a", new Uint8Array());
    await symlinkFusePath(fs, "/a", "/reference");
    const lookup = fs.lookup.bind(fs);
    let referenceReads = 0;
    t.mock.method(fs, "lookup", async (...args: Parameters<typeof lookup>) => {
      const entry = await lookup(...args);
      const link = new TextDecoder().decode(args[1]) === "reference";
      if (link) referenceReads++;
      return { ...entry, attr: { ...entry.attr, atimeNs: 200n, ctimeNs: 200n, mtimeNs: link ? 100n : 200n, birthtimeNs: link ? 100n : 200n } };
    });
    const before = [...(predicate === "-samefile" ? ["!"] : []), predicate, "/reference"];
    const after = [...(predicate === "-samefile" ? [] : ["!"]), predicate, "/reference"];
    assert.deepEqual(await run(fs, ["/a", ...before, "-follow", ...after, ...after]), {
      exitCode: 0, stdout: "/a\n", stderr: "",
    });
    assert.equal(referenceReads, 2, "one snapshot per reference and follow policy");
    for (const follow of ["-L", "-H"]) {
      assert.deepEqual(await run(fs, [follow, "/a", ...after, "-follow", ...after]), {
        exitCode: 0, stdout: "/a\n", stderr: "",
      });
    }
  });
}

test("find -follow falls back to dangling reference metadata", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await symlinkFusePath(fs, "/missing", "/link");
  assert.deepEqual(await run(fs, ["/link", "-follow", "-samefile", "/link", "!", "-newer", "/link"]), {
    exitCode: 0, stdout: "/link\n", stderr: "",
  });
});

test("find -follow preserves cycle detection and releases admitted memory", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await mkdirFusePath(fs, "/tree");
  await symlinkFusePath(fs, "/tree", "/tree/loop");
  let held = 0;
  const result = await run(fs, ["/tree", "-follow"], {
    memoryBudget: { reserve(bytes) { held += bytes; return () => { held -= bytes; }; } },
  });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "/tree\n/tree/loop\n");
  assert.ok(result.stderr.includes("ELOOP"), result.stderr);
  assert.equal(held, 0);
});
