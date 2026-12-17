import { fixedGlobParamRegexCache } from "../../src/shell/sync-extra-evaluators.js";
import assert from "node:assert/strict";
import test from "node:test";
import { basicCommands } from "../../src/commands/basic.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

for (const [suffix, tail, matches] of [
  ["*", "abc", true],
  ["[é]", "é", true],
  ["[", "[", true],
  ["[z-a]", "q", false],
  ["?", "x", true],
] as const) {
  test(`substitution cache stays bounded across disposed shells: ${suffix}`, async context => {
    fixedGlobParamRegexCache.clear();
    context.after(() => fixedGlobParamRegexCache.clear());
    const set = fixedGlobParamRegexCache.set;
    let peak = 0;
    let insertions = 0;
    context.mock.method(fixedGlobParamRegexCache, "set", (key: string, value: RegExp | null) => {
      const result = set.call(fixedGlobParamRegexCache, key, value);
      peak = Math.max(peak, result.size);
      insertions++;
      assert.equal(value instanceof RegExp, suffix === "?");
      return result;
    });

    for (let batch = 0; batch < 3; batch++) {
      const shell = new Shell({ fs: createMemoryFuseFileSystem() });
      for (const command of basicCommands()) shell.commands.register(command);
      try {
        const result = await shell.exec(`
          missing=ok
          for repeat in 1 2; do
            for i in {1..96}; do
              p="file${batch}_$i"'${suffix}'
              x="file${batch}_$i"'${tail}'
              y=\${x/$p/r}; z=\${missing/$p/r}
              echo "$y:$z"
            done
          done
        `);
        const expected = Array.from({ length: 96 }, (_, index) =>
          `${matches ? "r" : `file${batch}_${index + 1}${tail}`}:ok\n`).join("").repeat(2);
        assert.equal(result.exitCode, 0);
        assert.equal(result.stderr, "");
        assert.equal(result.stdout, expected);
      } finally {
        await shell.dispose();
      }
    }

    assert.ok(insertions >= 288, "each shell must exercise distinct cache entries");
    assert.ok(peak <= 256, `substitution cache peaked at ${peak} entries`);
  });
}
