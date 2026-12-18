import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell, ShellLimitError } from "../../src/shell/index.js";

for (const [name, value] of [
  ["before checkpoint", "a".repeat(4095)],
  ["at checkpoint", "a".repeat(4096)],
  ["after checkpoint", "a".repeat(4097)],
  ["large field", "a".repeat(200000)],
  ["multibyte checkpoint", "a".repeat(4095) + "🙂é"],
] as const) test(`delimiter-free expansion retains its field: ${name}`, async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() });
  context.after(() => shell.dispose());
  let observed: readonly string[] | undefined;
  shell.register({ name: "observe", execute(command) { observed = command.args; return { exitCode: 0 }; } });
  for (const expression of ["$x", '"$x"']) {
    const result = await shell.exec(`x='${value}'; set -- ${expression}; observe "$#" "$1"`, {
      limits: { maxExpansionBytes: Buffer.byteLength(value) * 6 },
    });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(observed, ["1", value]);
  }
});

for (const separator of [" ", ":", "🙂"]) test(`real separator after a long field: ${JSON.stringify(separator)}`, async context => {
  const prefix = "a".repeat(8193);
  const shell = new Shell({ fs: createMemoryFuseFileSystem() });
  context.after(() => shell.dispose());
  let observed: readonly string[] | undefined;
  shell.register({ name: "observe", execute(command) { observed = command.args; return { exitCode: 0 }; } });
  const result = await shell.exec(`IFS='${separator}'; x='${prefix}${separator}tail'; observe $x`, {
    limits: { maxExpansionBytes: prefix.length * 6 },
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(observed, [prefix, "tail"]);
});

test("delimiter-free expansion still enforces the byte limit", async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { VALUE: "界".repeat(4097) } });
  context.after(() => shell.dispose());
  await assert.rejects(shell.exec(": $VALUE", { limits: { maxExpansionBytes: 12290 } }),
    error => error instanceof ShellLimitError && error.limit === "maxExpansionBytes");
});
