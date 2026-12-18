import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { fileCommands } from "../../src/commands/file/index.js";
import { fixture } from "../commands/helpers.js";

test("bundled file sizes reads to the remaining allowance and accepts exact EOF", async t => {
  const memory = await fixture({ input: "hello\n", names: "input\n" });
  const lengths: number[] = [];
  const fs = new Proxy(memory, { get(target, property) {
    if (property === "read") return (...args: Parameters<typeof memory.read>) => {
      lengths.push(args[3]);
      return memory.read(...args);
    };
    const value: unknown = Reflect.get(target, property);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  const shell = new Shell({ fs, cwd: "/work" }).use(fileCommands({ limits: { maxInputBytes: 6, maxArgumentBytes: 10 } }));
  t.after(() => shell.dispose());
  const exact = await shell.exec("file input");
  assert.equal(exact.exitCode, 0, exact.stderr);
  assert.equal(exact.stdout, "input: ASCII text\n");
  assert.deepEqual(lengths, [6, 1]);

  lengths.length = 0;
  const limited = await shell.exec("file -f names");
  assert.equal(limited.exitCode, 1);
  assert.equal(limited.stderr, "file: argument limit exceeded\n");
  assert.deepEqual(lengths, [1, 1]);
});
