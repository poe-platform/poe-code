import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, type CommandContext } from "safe-bash-contracts";
import { createSedCommand } from "./index.js";

const cases = [
  ...["success", "parse failure", "denied growth", "abort"].map(ending => [ending, ["-f", "/script"]] as const),
  ["two programs", ["-f", "/script", "-f", "/script"]],
  ["denied join", ["-f", "/script", "-f", "/script"]],
  ["long file option", ["--file=/script"]],
] as const;
for (const [ending, args] of cases) test(`file program ownership survives compilation and releases on ${ending}`, async t => {
  const fs = createMemoryFuseFileSystem();
  const controller = new AbortController();
  const failure = new Error(ending);
  const source = ending === "parse failure" ? 's/' : 's/x/y/';
  await writeFuseFile(fs, "/script", new TextEncoder().encode(source));
  const read = fs.read.bind(fs);
  t.mock.method(fs, "read", (...args: Parameters<typeof fs.read>) => read(args[0], args[1], args[2], Math.min(args[3], 2), args[4]));
  const set = Map.prototype.set;
  t.mock.method(Map.prototype, "set", function (this: Map<unknown, unknown>, key: unknown, value: unknown) {
    assert.ok(!(typeof value === "object" && value !== null && "program" in value && "steps" in value), "file programs must not escape into the process cache");
    return set.call(this, key, value);
  });
  const close = t.mock.method(fs, "release");
  const forget = t.mock.method(fs, "forget");
  let live = 0, reservations = 0, output = "", diagnostic = "", consumed = false;
  const values = createCommandArguments([...args]);
  const context: CommandContext = {
    command: "sed", args: values.args, argumentValues: values, cwd: "/", env: {}, fs,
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
    if (ending === "abort") await assert.rejects(async () => await createSedCommand().execute(context), error => error === failure);
    else {
      const result = await createSedCommand().execute(context);
      if (!["parse failure", "denied growth", "denied join"].includes(ending)) {
        assert.equal(result.exitCode, 0, diagnostic);
        assert.equal(output, "y\n");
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
