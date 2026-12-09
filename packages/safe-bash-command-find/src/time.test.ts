import { statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import type { FuseFileSystem } from "@poe-code/safe-fs/runtime-core";
import { createFindCommand } from "./index.js";

async function run(fs: FuseFileSystem, args: string[]) {
  let stdout = "", stderr = "";
  const result = await createFindCommand().execute({
    command: "find", args, cwd: "/", env: {}, fs: fs,
    signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}

for (const [predicate, field] of [["-atime", "atimeNs"], ["-ctime", "ctimeNs"]] as const) {
  for (const [operand, expected] of [
    ["0", ["zero", "below-one"]], ["1", ["one", "below-two"]],
    ["+1", ["above-two"]], ["-1", ["future", "zero", "below-one", "one"]],
    ["+0", ["below-two", "two", "above-two"]], ["-0", ["future", "zero"]],
  ] as const) {
    test(`find ${predicate} ${operand} uses the selected timestamp and day boundaries`, async context => {
      const now = 1_700_000_000_000;
      const day = 86_400_000;
      context.mock.method(Date, "now", () => now);
      const ages = { future: -1, zero: 0, "below-one": day - 1, one: day, "below-two": day * 2 - 1, two: day * 2, "above-two": day * 2 + 1 };
      const fs = createMemoryFuseFileSystem();
      for (const name of Object.keys(ages)) await writeFuseFile(fs, `/${name}`, new Uint8Array());
      const core = fs, lookup = core.lookup.bind(core);
      context.mock.method(core, "lookup", async (...args: Parameters<typeof core.lookup>) => {
        const entry = await lookup(...args);
        const name = new TextDecoder().decode(args[1]) as keyof typeof ages;
        return { ...entry, attr: { ...entry.attr, mtimeNs: 0n, [field]: BigInt(now - ages[name]) * 1_000_000n } };
      });
      assert.deepEqual(await run(fs, [...Object.keys(ages), predicate, operand]),
        { exitCode: 0, stdout: expected.map(name => `${name}\n`).join(""), stderr: "" });
    });
  }

  for (const operand of [undefined, "", "x", "1.5", "--1", "++1", "1e2", "9007199254740991"]) {
    test(`find ${predicate} rejects ${JSON.stringify(operand)} before deleting`, async () => {
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/keep", new Uint8Array());
      const result = await run(fs, ["keep", "-delete", predicate, ...(operand === undefined ? [] : [operand])]);
      assert.equal(result.exitCode, 2);
      assert.equal(result.stdout, "");
      assert.match(result.stderr, /requires an argument|invalid.*(time|number)/u);
      assert.ok(await statFusePath(fs, "/keep", { followFinal: false }));
    });
  }
}
