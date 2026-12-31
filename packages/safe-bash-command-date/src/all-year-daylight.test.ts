import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createDateCommand } from "./index.js";
import { evalSyncDate } from "./date.js";

for (const [zone, time, offset, label] of [
  ["AAA0BBB,J1/0,J365/25", "13:00:00", "+0100", "BBB"],
  ["AAA0BBB,J1/0,J365/26", "13:00:00", "+0100", "BBB"],
  ["AAA0BBB-0:30,J1/0,J365/24:30", "12:30:00", "+0030", "BBB"],
  ["EST5EDT,0/0,J365/25", "08:00:00", "-0400", "EDT"],
  ["AAA0BBB,M1.1.0/-167,M12.5.0/167", "13:00:00", "+0100", "BBB"],
] as const) {
  test(`date retains all-year daylight time for ${zone} through every input route`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      for (const year of [2000, 2023, 2024, 2025]) {
        for (const month of [0, 5, 11]) {
          const input = `@${Date.UTC(year, month, 15, 12) / 1000}`;
          const bytes = new TextEncoder().encode(input + "\n");
          const original = bytes.slice();
          const expected = `${year}-${String(month + 1).padStart(2, "0")}-15 ${time}|${offset}|${label}\n`;
          await writeFuseFile(fs, "/dates", bytes);
          for (const route of ["argument", "file", "fragmented"]) {
            const args = [...(route === "argument" ? ["--date", input] : ["--file", route === "file" ? "/dates" : "-"]), "+%F %T|%z|%Z"];
            const values = createCommandArguments(args);
            let stdout = "", stderr = "";
            const fragments = async function* () {
              for (let index = 0; index < bytes.length; index++) yield bytes.subarray(index, index + 1);
            };
            const result = await createDateCommand().execute({
              command: "date", args: values.args, argumentValues: values, cwd: "/",
              env: { TZ: zone, LC_ALL: "C" }, fs, stdin: route === "fragmented" ? fragments() : toByteSource(""),
              stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
              stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
              signal: new AbortController().signal,
            });
            assert.deepEqual({ ...result, stdout, stderr }, { exitCode: 0, stdout: expected, stderr: "" }, `${input} via ${route}`);
            assert.deepEqual(await readFuseFile(fs, "/dates"), original);
            assert.deepEqual(bytes, original);
            if (route === "argument") assert.equal(evalSyncDate(args, zone), expected);
          }
        }
      }
    } finally { await fs.destroy(); }
  });
}
