import assert from "node:assert/strict";
import test from "node:test";
import { createBzip2Command } from "../../src/commands/bzip2/index.js";
import { createCommandArguments, toByteSource } from "../../src/contracts/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";

test("bundled bzip2 cancels before exhausting missing operands", async t => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "setImmediate");
  Reflect.deleteProperty(globalThis, "setImmediate");
  t.after(() => { if (descriptor) Object.defineProperty(globalThis, "setImmediate", descriptor); });
  t.mock.method(performance, "now", () => 0);
  const controller = new AbortController();
  const reason = { cancelled: true };
  const timer = setTimeout(() => controller.abort(reason), 0);
  t.after(() => clearTimeout(timer));
  const operands = Array.from({ length: 256 }, (_, index) => `missing${index}`);
  let diagnostics = 0;
  const result = createBzip2Command().execute({
    command: "bzip2", args: createCommandArguments(operands).args, cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), signal: controller.signal, stdin: toByteSource(""),
    stdout: { write: async () => assert.fail("missing operands must not write output") },
    stderr: { write: async () => { diagnostics++; } },
  });
  await assert.rejects(async () => await result, error => error === reason);
  assert.ok(diagnostics > 0 && diagnostics < operands.length);
});
