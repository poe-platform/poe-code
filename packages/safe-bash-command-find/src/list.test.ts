import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource, type FuseFileSystem } from "safe-bash-contracts";
import { createFindCommand } from "./index.js";

for (const or of ["-o", "-or"]) {
  const cases = [
    { name: "reported name predicates", args: ["-name", "*.a", "-print", ",", "-name", "*.b", or, "-name", "*.c", "-print"], output: "/a.a\n/c.c\n" },
    { name: "OR on both sides of a comma", args: ["-true", or, "-print", ",", "-false", or, "-print"], output: "/a.a\n/b.b\n/c.c\n" },
    { name: "chained commas evaluate actions in order", args: ["-print", ",", "-true", or, "-print", ",", "-false", or, "-print"], output: "/a.a\n/a.a\n/b.b\n/b.b\n/c.c\n/c.c\n" },
    { name: "parenthesized list returns its right-hand value", args: ["(", "-print", ",", "-true", or, "-false", ")", "-a", "-print"], output: "/a.a\n/a.a\n/b.b\n/b.b\n/c.c\n/c.c\n" },
    { name: "false list result suppresses implicit print", args: ["-true", ",", "-false", or, "-false"], output: "" },
  ];
  for (const scenario of cases) {
    test(`find comma precedence with ${or}: ${scenario.name}`, async () => {
      const args = ["/a.a", "/b.b", "/c.c", ...scenario.args];
      const fs = createMemoryFuseFileSystem();
      for (const path of args.slice(0, 3)) await writeFuseFile(fs, path, new Uint8Array());
      let stdout = "", stderr = "";
      const result = await createFindCommand().execute({
        command: "find", args, cwd: "/", env: {}, fs: fs, stdin: toByteSource(""),
        signal: new AbortController().signal,
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.equal(stdout, scenario.output);
    });
  }
}

test("find comma awaits actions and preserves OR short-circuiting", async () => {
  const calls: string[] = [];
  const result = await createFindCommand().execute({
    command: "find", args: ["/", "-maxdepth", "0", "-exec", "probe", "left", ";", ",",
      "-exec", "probe", "right", ";", "-o", "-exec", "probe", "skipped", ";"],
    cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), stdin: toByteSource(""),
    signal: new AbortController().signal,
    stdout: { async write() {} }, stderr: { async write() {} },
    async invoke(_command, args) {
      await Promise.resolve();
      calls.push(args[0]!);
      return { exitCode: args[0] === "left" ? 1 : 0 };
    },
  });
  assert.equal(result.exitCode, 0);
  assert.deepEqual(calls, ["left", "right"]);
});

async function find(fs: FuseFileSystem, args: string[]) {
  let stdout = "", stderr = "";
  const result = await createFindCommand().execute({
    command: "find", args, cwd: "/", env: {}, fs, stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}

test("find batches child metadata through statChildren", async () => {
  const backing = createMemoryFuseFileSystem();
  await mkdirFusePath(backing, "/d/sub", { recursive: true });
  for (let i = 0; i < 1200; i++) await writeFuseFile(backing, `/d/f${i}`, new Uint8Array(1));
  await writeFuseFile(backing, "/d/sub/inner", new Uint8Array(1));
  const expected = await find(backing, ["/d", "-size", "-2k"]);
  const batches: number[] = [];
  let lookups = 0;
  const batching: FuseFileSystem = { ...backing,
    async lookup(...args: Parameters<FuseFileSystem["lookup"]>) {
      if (new TextDecoder().decode(args[1]).startsWith("f")) lookups++;
      return backing.lookup(...args);
    },
    async statChildren(parent, names) {
      batches.push(names.length);
      return Promise.all(names.map(async name => {
        const entry = await backing.lookup(parent, name);
        await backing.forget(entry.ino, 1);
        return entry.attr;
      }));
    } };
  const result = await find(batching, ["/d", "-size", "-2k"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, expected.stdout);
  assert.deepEqual(batches, [1000, 201, 1]);
  assert.equal(lookups, 0);
});
