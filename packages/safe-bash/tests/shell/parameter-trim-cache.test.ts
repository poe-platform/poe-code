import assert from "node:assert/strict";
import test from "node:test";
import { basicCommands } from "../../src/commands/basic.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { trimGlobParamRegexCache } from "../../src/shell/sync-extra-evaluators.js";

for (const suffixes of [["*part*"], ["*part?"], ["*part?", "*part*"]]) {
  test(`prefix trim cache stays bounded across disposed shells: ${suffixes.join(", ")}`, async context => {
    trimGlobParamRegexCache.clear();
    context.after(() => trimGlobParamRegexCache.clear());
    const set = trimGlobParamRegexCache.set;
    let peak = 0;
    let insertions = 0;
    context.mock.method(trimGlobParamRegexCache, "set", (key: string, value: RegExp | null) => {
      const result = set.call(trimGlobParamRegexCache, key, value);
      peak = Math.max(peak, result.size);
      insertions++;
      assert.equal(value instanceof RegExp, key.endsWith("?"));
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
              for suffix in ${suffixes.map(suffix => `'${suffix}'`).join(" ")}; do
                p="report_${batch}_$i$suffix"
                x="report_${batch}_$i"'apartXpartYtail'
                shortest=\${x#$p}; longest=\${x##$p}
                miss_short=\${missing#$p}; miss_long=\${missing##$p}
                echo "$shortest:$longest:$miss_short:$miss_long"
              done
            done
          done
        `);
        const expected = suffixes.map(suffix => suffix.endsWith("?")
          ? "partYtail:tail:ok:ok\n"
          : "XpartYtail::ok:ok\n").join("").repeat(96 * 2);
        assert.equal(result.exitCode, 0);
        assert.equal(result.stderr, "");
        assert.equal(result.stdout, expected);
      } finally {
        await shell.dispose();
      }
    }

    assert.ok(insertions >= 576 * suffixes.length, "each shell must exercise distinct cache entries");
    assert.ok(peak <= 256, `prefix trim cache peaked at ${peak} entries`);
  });
}
