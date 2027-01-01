import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createDfCommand, evalSyncDf } from "./index.js";

const max = Number.MAX_SAFE_INTEGER;
const cases: { name: string; counters: (number | null)[][]; total: string[]; scale?: string }[] = [
  { name: "empty boundary", counters: [[max, 0, max], [2, 0, 2]], total: ["9007199254740993", "0", "9007199254740993", "0%"] },
  { name: "full boundary", counters: [[max, max, 0], [2, 2, 0]], total: ["9007199254740993", "9007199254740993", "0", "100%"] },
  { name: "small control", counters: [[10, 3, 5], [2, 1, 1]], total: ["12", "4", "6", "40%"] },
  { name: "unknown counters", counters: [[max, null, max], [2, 2, null]], total: ["9007199254740993", "2", String(max), "1%"] },
  { name: "unknown capacity", counters: [[null, max, 0], [2, 2, 0]], total: ["2", "9007199254740993", "0", "100%"] },
  { name: "all unknown", counters: [[null, null, null], [null, null, null]], total: ["0", "0", "0", "-"] },
  { name: "negative availability", counters: [[max, max, -max], [2, 2, -2]], total: ["9007199254740993", "9007199254740993", "-9007199254740993", "-"] },
  { name: "fractional control", counters: [[10, 0.5, 1], [2, 0.5, 1]], total: ["12", "1", "2", "34%"] },
  { name: "block rounding", counters: [[max, 0, max], [2, 0, 2]], scale: "-B2", total: ["4503599627370497", "0", "4503599627370497", "0%"] },
  { name: "binary human rounding", counters: [[max, 0, max], [2, 0, 2]], scale: "-h", total: ["8.1P", "0", "8.1P", "0%"] },
  { name: "decimal human rounding", counters: [[9000000000000000, 0, 9000000000000000], [1, 0, 1]], scale: "-H", total: ["9.1P", "0", "9.1P", "0%"] },
  { name: "percentage boundary", counters: [[4503599627370495, 945755921747804, 3557843705622691], [4503599627370498, 945755921747805, 3557843705622693]], total: ["9007199254740993", "1891511843495609", "7115687411245384", "22%"] },
];

for (const { name, counters, total, scale = "-B1" } of cases) {
  for (const reverse of [false, true]) {
    test(`df exact totals: ${name}, reversed=${reverse}`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      const mounts = Object.freeze((reverse ? [...counters].reverse() : counters).map(([size, used, avail], i) => Object.freeze({
        source: `disk${i}`, fstype: "fixture", target: `/m${i}`,
        totalBytes: size!, usedBytes: used!, availableBytes: avail!,
        totalInodes: size!, usedInodes: used!, availableInodes: avail!,
      })));
      const command = createDfCommand({ mounts });
      const env = { LC_ALL: "C" };
      const args = [scale, "--output=source,size,used,avail,pcent,itotal,iused,iavail,ipcent"];
      const run = async (args: string[]) => {
        let stdout = "", stderr = "";
        const result = await command.execute({
          command: "df", args: createCommandArguments(args).args, cwd: "/", env, fs,
          stdin: toByteSource(""), signal: new AbortController().signal,
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        assert.deepEqual({ ...result, stderr }, { exitCode: 0, stderr: "" });
        assert.equal(evalSyncDf(args, "/", env, () => assert.fail("unexpected inspection"), command.execute), stdout);
        return stdout.trim().split("\n").slice(1).map(line => line.trim().split(/\s+/));
      };
      const individual = await run(args);
      const rows = await run([...args, "--total"]);
      assert.deepEqual(rows.slice(0, -1), individual);
      const inodeTotal = scale === "-B2" ? ["9007199254740993", "0", "9007199254740993", "0%"] : total;
      assert.deepEqual(rows.at(-1), ["total", ...total, ...inodeTotal]);
    });
  }
}
