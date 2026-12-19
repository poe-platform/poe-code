import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { setup } from "./helpers.js";

test("small read fields release discarded records while their array remains live", () => {
  execFileSync(process.execPath, ["--expose-gc", "--import", "tsx", "--input-type=module", "-e", `
    import assert from "node:assert/strict";
    import { setup } from ${JSON.stringify(new URL("./helpers.ts", import.meta.url).href)};
    const { shell } = setup();
    const measurements = [];
    async function heap() {
      await new Promise(setImmediate);
      global.gc();
      global.gc();
      return process.memoryUsage().heapUsed;
    }
    try {
      for (const trimmed of [false, true]) {
        const samples = [];
        for (const keep of [false, true]) {
          const stdin = { async *[Symbol.asyncIterator]() {
            for (let i = 0; i < 24; i++) {
              const row = new Uint8Array(512 * 1024).fill(trimmed ? 32 : 65);
              row[0] = 10;
              row.fill(65, 1, 25);
              row[25] = 32;
              row[row.length - 1] = 10;
              yield row;
            }
            // The shell is suspended in its next read, with all saved keys live.
            samples.push(await heap());
          } };
          const result = await shell.exec('i=0; while read -r; do read -r key' +
            (trimmed ? '' : ' rest') + '; a[i++]=' +
            (keep ? '$key' : 'AAAAAAAAAAAAAAAAAAAAAAAA') +
            '; unset key rest; done; say "\${#a[@]} \${#a[0]}"; args "\${a[@]}"', { stdin });
          assert.equal(result.exitCode, 0, result.stderr);
          assert.equal(result.stderr, "");
          assert.equal(result.stdout, "24 24\\n" + JSON.stringify(Array(24).fill("A".repeat(24))));
        }
        measurements.push({ trimmed, retained: samples[1] - samples[0] });
      }
      assert.ok(measurements.every(({ retained }) => retained < 3 * 1024 * 1024), JSON.stringify(measurements));
    } finally { await shell.dispose(); }
  `], { stdio: "pipe" });
});

for (const { name, script, prefix, suffix, expected } of [
  { name: "escaped whitespace", script: "read key rest", prefix: "first\\ key ", suffix: "", expected: ["first key"] },
  { name: "escaped custom IFS", script: "IFS=: read key rest", prefix: "first\\:key:", suffix: "", expected: ["first:key"] },
  { name: "last-variable remainder", script: "read rest key", prefix: "", suffix: " first\\ key  last\\  ", expected: ["first key  last"] },
  { name: "empty IFS", script: "IFS= read -r key", prefix: " first ", suffix: " last ", expected: undefined },
]) test(`read fields from large records preserve ${name}`, async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const record = prefix + "A".repeat(8192) + suffix;
  const result = await shell.exec(`${script}; args "$key"`, { stdin: record + "\n" });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(JSON.parse(result.stdout), expected ?? [record]);
});
