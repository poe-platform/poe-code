import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { RegexSession } from "safe-bash-regex-engine/execution/portable";
import { createBoundedRegexProvider } from "safe-bash-regex-engine/execution/bounded-provider";
import { createGrepCommand, type GrepCommandsOptions } from "./index.js";
import { alias } from "./aliases.js";

for (const [name, args, chunks, expected] of [
  ["egrep", ["-c", "[[:alpha:]]+"], ["abc\n123\n", "é\n😀\n", "xyz\n456\n"], "3\n"],
  ["fgrep", ["-ic", "s"], ["S\n123\n", "ſ\n😀\n", "s\n456\n"], "3\n"],
] as const) for (const mode of ["default", "finite", "custom"] as const) {
  test(`${name} ASCII batches preserve Unicode transitions with ${mode} provider`, async t => {
    const provider = createBoundedRegexProvider(mode === "finite" ? { maxWork: 100000 } : {});
    const options: GrepCommandsOptions = mode === "default" ? {} : {
      regexExecutor: mode === "custom" ? { createWorker: options => provider.createWorker(options) } : provider,
    };
    const calls = t.mock.method(RegexSession.prototype, "runSync");
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    let stdout = "", stderr = "";
    const result = await alias(name, createGrepCommand(options)).execute({
      command: name, args, cwd: "/", env: {}, fs,
      stdin: (async function* () {
        for (const text of chunks) yield new TextEncoder().encode(text);
      })(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      signal: new AbortController().signal,
    });
    assert.deepEqual({ ...result, stdout, stderr }, { exitCode: 0, stdout: expected, stderr: "" });
    assert.deepEqual(calls.mock.calls.map(call => {
      const [descriptor, rows] = call.arguments;
      return [descriptor.kind === "grep" && descriptor.unicode, rows.length];
    }), [[true, 0], [mode !== "default", 2], [true, 2], [mode !== "default", 2]]);
  });
}

for (const [name, args, chunks, expected] of [
  ["egrep", ["-c", "group0[13]"], ["group01\ngroup02\ngro", "up03"], "2\n"],
  ["egrep", ["-c", "[é]"], ["e\n", "é\n"], "1\n"],
  ["egrep", ["-w", "a"], ["a\nba\n", "éa\naé\na\n", "a\n"], "a\na\na\n"],
  ["egrep", ["-i", "[a-z]+"], ["ABC\n123\n", "é\n", "xyz\n"], "ABC\nxyz\n"],
  ["egrep", ["-c", "[^x]"], ["a\nx\n", "😀\n", "b"], "3\n"],
  ["fgrep", ["-inbo", "[s]"], ["[S]\nplain\n", "[ſ]\n", "[s]"], "1:0:[S]\n3:10:[ſ]\n4:15:[s]\n"],
  ["fgrep", ["-iw", "a"], ["A\nbA\n", "éa\naé\nA\n", "a\n"], "A\nA\na\n"],
] as const) test(`${name} mixed batches: ${args.join(" ")}`, async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  let stdout = "", stderr = "";
  const result = await alias(name, createGrepCommand()).execute({
    command: name, args, cwd: "/", env: {}, fs,
    stdin: (async function* () { for (const chunk of chunks) yield new TextEncoder().encode(chunk); })(),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    signal: new AbortController().signal,
  });
  assert.deepEqual({ ...result, stdout, stderr }, { exitCode: 0, stdout: expected, stderr: "" });
});

for (const [name, args] of [["egrep", ["group0[13]"]], ["fgrep", ["-i", "group01"]]] as const)
for (const cancel of [false, true]) test(`${name} ASCII batching preserves ${cancel ? "cancellation" : "output backpressure"}`, async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const controller = new AbortController();
  const reason = new Error("stop ASCII scan");
  let closed = false, written = false;
  let cancellation: ReturnType<typeof setImmediate> | undefined;
  t.after(() => clearImmediate(cancellation));
  const execution = alias(name, createGrepCommand()).execute({
    command: name, args, cwd: "/", env: {}, fs,
    stdin: (async function* () {
      try {
        if (cancel) cancellation = setImmediate(() => controller.abort(reason));
        yield new TextEncoder().encode(cancel ? "group00 ".repeat(4096) + "\n" : "group01\n");
        assert.ok(written, "next input pull must await the output sink");
      } finally { closed = true; }
    })(),
    stdout: { async write(bytes) {
      assert.equal(cancel, false, "cancelled matching must not emit output");
      await Promise.resolve();
      assert.equal(new TextDecoder().decode(bytes), "group01\n");
      written = true;
    } },
    stderr: { async write() { assert.fail("no diagnostic expected"); } },
    signal: controller.signal,
  });
  if (cancel) await assert.rejects(async () => execution, error => error === reason);
  else assert.deepEqual(await execution, { exitCode: 0 });
  assert.equal(closed, true);
});
