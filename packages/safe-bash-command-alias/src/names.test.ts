import assert from "node:assert/strict";
import test from "node:test";
import type { CommandContext } from "safe-bash-contracts";
import { createAliasCommand } from "./index.js";

test("alias preserves carriage returns in definition, storage and named lookup", async () => {
  const aliases = new Map<string, string>();
  const stdout: number[] = [];
  const stderr: number[] = [];
  const context = {
    args: ["a\rb=v", "a\rb"], signal: new AbortController().signal,
    stdout: { write(bytes: Uint8Array) { stdout.push(...bytes); } },
    stderr: { write(bytes: Uint8Array) { stderr.push(...bytes); } },
  } as CommandContext;
  assert.equal((await createAliasCommand({ aliases }).execute(context)).exitCode, 0);
  assert.deepEqual([...aliases], [["a\rb", "v"]]);
  assert.deepEqual(stdout, [...new TextEncoder().encode("alias a\rb='v'\n")]);
  assert.deepEqual(stderr, []);
});

for (const char of " \t\n/$`;|&()<>'\"\\") {
  test(`alias still rejects name character ${JSON.stringify(char)} without changing state`, async () => {
    const aliases = new Map([["existing", "value"]]);
    let stderr = "";
    const name = `a${char}b`;
    const context = {
      args: [`${name}=v`], signal: new AbortController().signal,
      stderr: { write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
    } as CommandContext;
    assert.equal((await createAliasCommand({ aliases }).execute(context)).exitCode, 1);
    assert.equal(stderr, `alias: \`${name}': invalid alias name\n`);
    assert.deepEqual([...aliases], [["existing", "value"]]);
  });
}

for (const name of ["a\rb", "é\r😀"]) {
  for (const limit of ["maxArgumentBytes", "maxAliasBytes"] as const) {
    test(`alias counts carriage-return name bytes at the ${limit} boundary: ${JSON.stringify(name)}`, async (t) => {
      const encoder = new TextEncoder();
      const args = [`${name}=v`];
      const bytes = encoder.encode(limit === "maxArgumentBytes" ? args[0] : name + "v").length;
      const write = t.mock.fn();
      const context = { args, signal: new AbortController().signal, stderr: { write } } as CommandContext;
      const aliases = new Map<string, string>();
      const rejected = createAliasCommand({ aliases, limits: { [limit]: bytes - 1 } });
      await assert.rejects(async () => rejected.execute(context), {
        name: "RangeError",
        message: limit === "maxArgumentBytes" ? "alias argument limit exceeded" : "alias storage limit exceeded",
      });
      assert.equal(aliases.size, 0);
      const accepted = createAliasCommand({ aliases, limits: { [limit]: bytes } });
      assert.equal((await accepted.execute(context)).exitCode, 0);
      assert.deepEqual([...aliases], [[name, "v"]]);
      assert.equal(write.mock.callCount(), 0);
    });
  }
}
