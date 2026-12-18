import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { writeFuseFile, statFusePath } from "@poe-code/safe-fs/runtime-core";
import { run } from "./test-helpers.js";

// Recorded jq 1.7.1 behavior: -f selects a mode; the program is an operand.
for (const asyncArguments of [false, true]) {
  const prefix = asyncArguments ? ["--rawfile", "value", "/value"] : [];
  for (const args of [
    ["-ncf", "/p"],
    ["-f", "-n", "/p"],
    ["-nc", "-f", "/p"],
    ["--from-file", "-nc", "/p"],
    ["-fnc", "/p"],
    ["-f", "-nc", "--", "-p"],
    ["-ncf", "/p", "/data"],
  ]) {
    test(`jq file program ${JSON.stringify(args)} with async arguments ${asyncArguments}`, async t => {
      const backing = createMemoryFuseFileSystem();
      t.after(() => backing.destroy());
      for (const [path, content] of [["/p", "1"], ["/-p", "1"], ["/value", "raw"], ["/data", "2"]] as const) {
        await writeFuseFile(backing, path, new TextEncoder().encode(content));
      }
      const opened: bigint[] = [];
      const closed: bigint[] = [];
      const result = await run([...prefix, ...args], "", {}, { fs: {
        ...backing,
        async open(ino, ...rest) { opened.push((await backing.getattr(ino)).ino!); return backing.open(ino, ...rest); },
        async openSnapshot(ino, ...rest) { opened.push((await backing.getattr(ino)).ino!); return backing.openSnapshot!(ino, ...rest); },
        async release(ino, ...rest) { closed.push((await backing.getattr(ino)).ino!); return backing.release(ino, ...rest); },
      } });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "1\n");
      assert.equal(result.stderr, "");
      const program = await statFusePath(backing, args.includes("-p") ? "/-p" : "/p");
      const expected = asyncArguments ? [(await statFusePath(backing, "/value")).ino, program.ino] : [program.ino];
      assert.deepEqual(opened, expected);
      assert.deepEqual(closed, expected);
    });
  }

  for (const args of [["-f"], ["-f", "-n"], ["--from-file", "-n", "--"], ["-nfprogram"]]) {
    test(`jq rejects missing or attached program ${JSON.stringify(args)} with async arguments ${asyncArguments}`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      await writeFuseFile(fs, "/value", new TextEncoder().encode("raw"));
      const result = await run([...prefix, ...args], "", {}, { fs });
      assert.equal(result.exitCode, 2);
      assert.equal(result.stdout, "");
      assert.ok(result.stderr.includes(args.includes("-nfprogram") ? "unsupported option -nfprogram" : "-f requires a program file"), result.stderr);
    });
  }
}

for (const { program, limits, exitCode, diagnostic } of [
  { program: "1 ", limits: { maxSourceBytes: 2 }, exitCode: 0, diagnostic: "" },
  { program: "1  ", limits: { maxSourceBytes: 2 }, exitCode: 5, diagnostic: "maxSourceBytes" },
  { program: "[[[[1]]]]", limits: { maxAstDepth: 2 }, exitCode: 5, diagnostic: "maxAstDepth" },
]) {
  test(`jq clustered file mode retains ${JSON.stringify(limits)} for ${program}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/p", new TextEncoder().encode(program));
    const result = await run(["-ncf", "/p"], "", { limits }, { fs });
    assert.equal(result.exitCode, exitCode, result.stderr);
    assert.equal(result.stdout, exitCode === 0 ? "1\n" : "");
    assert.ok(result.stderr.includes(diagnostic));
  });
}

test("jq interleaved file mode propagates cancellation and closes the program", async t => {
  const backing = createMemoryFuseFileSystem();
  t.after(() => backing.destroy());
  await writeFuseFile(backing, "/p", new TextEncoder().encode("1"));
  const controller = new AbortController();
  const reason = new Error("stop reading program");
  let closed = 0;
  await assert.rejects(run(["-f", "-n", "/p"], "", {}, {
    signal: controller.signal,
    fs: {
      ...backing,
      async read(...args) {
        controller.abort(reason);
        return backing.read(...args);
      },
      async release(...args) { closed++; return backing.release(...args); },
    },
    stdout: { write() { assert.fail("stdout after cancellation"); } },
    stderr: { write() { assert.fail("stderr after cancellation"); } },
  }), error => error === reason);
  assert.equal(closed, 1);
});
