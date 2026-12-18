import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, type CommandContext } from "safe-bash-contracts";
import { createAwkCommand } from "./index.js";

const cases = [
  ...["success", "parse failure", "denied growth", "abort"].map(ending => [ending, ["-f", "/script"]] as const),
  ["two programs", ["-f", "/script", "-f", "/script"]],
  ["denied join", ["-f", "/script", "-f", "/script"]],
  ["exec option", ["-E", "/script"]], ["include option", ["-i", "/script", "{}"]], ["include directive", ['@include "/script"']], ["AWKPATH search", ["-f", "script"]],
] as const;
for (const [ending, args] of cases) test(`file program ownership survives compilation and releases on ${ending}`, async t => {
  const fs = createMemoryFuseFileSystem();
  const controller = new AbortController();
  const failure = new Error(ending);
  const source = ending === "parse failure" ? 'BEGIN {' : '{ print "y" }';
  await writeFuseFile(fs, "/script", new TextEncoder().encode(source));
  const read = fs.read.bind(fs);
  t.mock.method(fs, "read", (...args: Parameters<typeof fs.read>) => read(args[0], args[1], args[2], Math.min(args[3], 2), args[4]));
  const close = t.mock.method(fs, "release");
  const forget = t.mock.method(fs, "forget");
  let live = 0, reservations = 0, output = "", diagnostic = "", consumed = false;
  const values = createCommandArguments([...args]);
  const context: CommandContext = {
    command: "awk", args: values.args, argumentValues: values, cwd: "/", env: {}, fs,
    signal: controller.signal,
    memoryBudget: { reserve(bytes) {
      if (++reservations === 5 && ending === "denied growth") throw failure;
      if (ending === "denied join" && bytes === 2 * (2 * source.length + 1)) throw failure;
      live += bytes;
      let released = false;
      return () => { assert.equal(released, false); released = true; live -= bytes; };
    } },
    stdin: { async *[Symbol.asyncIterator]() {
      consumed = true;
      assert.ok(live >= 2 * source.length, "compiled program must retain file text ownership");
      if (ending === "two programs") assert.ok(live >= 8 * source.length + 2, "sources and joined program overlap");
      if (ending === "abort") { controller.abort(failure); throw failure; }
      yield new TextEncoder().encode("x\n");
    } },
    stdout: { async write(chunk) { assert.ok(live >= 2 * source.length); output += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } },
  };
  try {
    if (ending === "abort") await assert.rejects(async () => await createAwkCommand().execute(context), error => error === failure);
    else {
      const result = await createAwkCommand().execute(context);
      if (!["parse failure", "denied growth", "denied join"].includes(ending)) {
        assert.equal(result.exitCode, 0, diagnostic);
        assert.equal(output, ending === "two programs" ? "y\ny\n" : "y\n");
        assert.equal(consumed, true);
      } else {
        assert.notEqual(result.exitCode, 0);
        assert.equal(consumed, false);
        assert.equal(output, "");
      }
    }
    assert.ok(close.mock.callCount() >= 1);
    assert.ok(forget.mock.callCount() >= 1);
    assert.equal(live, 0);
  } finally { await fs.destroy(); }
});
