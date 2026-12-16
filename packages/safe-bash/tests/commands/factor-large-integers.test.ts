import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { factorCommands } from "../../src/commands/factor/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled factor handles large primes and semiprimes within bounded work", async context => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(factorCommands({ limits: { maxWork: 5_000_000 } }));
  context.after(async () => { await shell.dispose(); await fs.destroy(); });
  const prime = "170141183460469231731687303715884105727";
  const result = await shell.exec(`factor ${prime} > /factors`);
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/factors")), `${prime}: ${prime}\n`);
  const streamed = await shell.exec("factor -h", { stdin: "18446744400127067027\n" });
  assert.deepEqual([streamed.exitCode, streamed.stdout, streamed.stderr], [0, "18446744400127067027: 4294967311 4294967357\n", ""]);
});
