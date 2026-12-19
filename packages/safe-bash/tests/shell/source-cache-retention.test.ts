import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { basicCommands } from "../../src/commands/basic.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";

test("cached source slices release host records before cache eviction", context => {
  const output = execFileSync(process.execPath, ["--expose-gc", "--import", "tsx", "--input-type=module", "-e", `
    import assert from "node:assert/strict";
    import { basicCommands } from ${JSON.stringify(new URL("../../src/commands/basic.ts", import.meta.url).href)};
    import { createMemoryFuseFileSystem } from ${JSON.stringify(new URL("../../src/fs/memory/index.ts", import.meta.url).href)};
    import { Shell } from ${JSON.stringify(new URL("../../src/shell/shell.ts", import.meta.url).href)};
    async function heap() {
      await new Promise(setImmediate);
      global.gc();
      global.gc();
      return process.memoryUsage().heapUsed;
    }
    for (const locale of [undefined, "C", "C.UTF-8"]) {
      const measurements = [];
      for (const copy of [true, false]) {
        const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: locale === undefined ? undefined : { LC_ALL: locale } });
        for (const command of basicCommands()) shell.register(command);
        async function run(index, size) {
          const word = "retained_batch_" + String(index).padStart(6, "0");
          const record = "echo " + word + "\\necho " + word + "\\n" + "x".repeat(size);
          const source = record.slice(0, record.lastIndexOf("\\n"));
          const result = await shell.exec(copy ? Array.from(source).join("") : source);
          assert.deepEqual([result.exitCode, result.stderr, result.stdout], [0, "", word + "\\n" + word + "\\n"]);
        }
        try {
          await run(99, 0);
          const start = await heap();
          for (let index = 0; index < 32; index++) await run(index, 1048576);
          measurements.push(await heap() - start);
          // All 32 large-record entries remain resident when measured and reused.
          for (let index = 0; index < 32; index++) await run(index, 0);
        } finally { await shell.dispose(); }
      }
      console.log((locale ?? "default") + " copied/sliced heap growth: " + JSON.stringify(measurements));
      assert.ok(measurements[1] - measurements[0] < 3 * 1024 * 1024, JSON.stringify(measurements));
    }
  `], { encoding: "utf8", stdio: "pipe" });
  context.diagnostic(output.trim());
});

test("sliced source preserves code units and reuses cached syntax", async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() });
  for (const command of basicCommands()) shell.register(command);
  context.after(() => shell.dispose());
  const source = "echo 'é🙂\ud800'\necho retained_identifier";
  const record = source + "\n" + "x".repeat(8192);
  const sliced = record.slice(0, source.length);
  const first = await shell.exec(sliced);
  const cache = shell._getSourceParseCache(source, shell._resolvedLimits.maxSyntaxDepth);
  assert.equal(cache.source, source);
  const firstUnit = cache.first0;
  const nextUnit = firstUnit?.nextCached;
  assert.ok(firstUnit && nextUnit);
  const second = await shell.exec(source);
  assert.deepEqual([first.exitCode, first.stderr, first.stdout], [0, "", "é🙂�\nretained_identifier\n"]);
  assert.deepEqual([second.exitCode, second.stderr, second.stdout], [first.exitCode, first.stderr, first.stdout]);
  assert.equal(shell._getSourceParseCache(source, shell._resolvedLimits.maxSyntaxDepth), cache);
  assert.equal(cache.first0, firstUnit);
  assert.equal(firstUnit.nextCached, nextUnit);
});
