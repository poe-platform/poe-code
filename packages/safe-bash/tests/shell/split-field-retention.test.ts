import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { setup } from "./helpers.js";

test("short split fields release discarded substitution output in a live session", () => {
  execFileSync(process.execPath, ["--expose-gc", "--import", "tsx", "--input-type=module", "-e", `
    import assert from "node:assert/strict";
    import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
    import { setup } from ${JSON.stringify(new URL("./helpers.ts", import.meta.url).href)};
    async function heap() {
      await new Promise(setImmediate);
      global.gc();
      global.gc();
      return process.memoryUsage().heapUsed;
    }
    const measurements = [];
    for (const length of [128, 1048576]) {
      const { shell, fs } = setup();
      const session = shell.createSession();
      try {
        await writeFuseFile(fs, "/data", new TextEncoder().encode("abcdefghijklmnop " + "x".repeat(length)));
        const start = await heap();
        const script = Array.from({ length: 30 }, (_, i) => "set -- $(</data); row" + i + "=$1; set --").join("; ");
        const result = await session.exec(script);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        measurements.push(await heap() - start);
        const saved = await session.exec("args " + Array.from({ length: 30 }, (_, i) => '\\"$row' + i + '\\"').join(" "));
        assert.equal(saved.exitCode, 0, saved.stderr);
        assert.equal(saved.stderr, "");
        assert.deepEqual(JSON.parse(saved.stdout), Array(30).fill("abcdefghijklmnop"));
      } finally { await session.dispose(); await shell.dispose(); }
    }
    assert.ok(measurements[1] - measurements[0] < 3 * 1024 * 1024, JSON.stringify(measurements));
  `], { stdio: "pipe" });
});

for (const { name, prefix, suffix, script, expected } of [
  { name: "default whitespace", prefix: " \tfirst_identifier \n ", suffix: " last_identifier \t", script: "set -- $(</data)", expected: ["first_identifier", "last_identifier"] },
  { name: "custom IFS empty fields", prefix: ":first_identifier::", suffix: ":last_identifier:", script: "IFS=:; set -- $(</data)", expected: ["", "first_identifier", "", "last_identifier"] },
  { name: "multibyte text and IFS", prefix: "é🙂first_identifieré", suffix: "é最後_identifier🙂", script: "IFS=é; set -- $(</data)", expected: ["", "🙂first_identifier", "最後_identifier🙂"] },
  { name: "quoted substitution", prefix: " first_identifier ", suffix: " last_identifier ", script: 'set -- "$(</data)"', expected: undefined },
  { name: "empty IFS", prefix: " first_identifier ", suffix: " last_identifier ", script: "IFS=; set -- $(</data)", expected: undefined },
]) test(`splitting large substitutions preserves ${name}`, async context => {
  const { shell, fs } = setup();
  context.after(() => shell.dispose());
  const padding = "x".repeat(8192);
  const text = prefix + padding + suffix;
  await writeFuseFile(fs, "/data", new TextEncoder().encode(text));
  const result = await shell.exec(`${script}; args "$@"`, { env: { LC_ALL: "C.UTF-8" } });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  const fields = expected === undefined ? [text] : [...expected.slice(0, -1), padding, expected.at(-1)];
  assert.deepEqual(JSON.parse(result.stdout), fields);
});
