import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createBytePipe, createCommandArguments } from "safe-bash-contracts";
import { createNcalCommand, evalSyncCal } from "./index.js";

// FreeBSD releng/14.0 usr.bin/ncal/ncal.c mkmonthr leaves week cells blank
// when the column's first absolute day is at or before the last Julian day.
const cases = [
  { args: ["2", "1700"], weeks: ["", "", "", "", "", ""] },
  { args: ["9", "1752"], weeks: ["", "38", "39", "", "", ""] },
  { args: ["2", "2024"], weeks: ["5", "6", "7", "8", "9", ""] },
  { args: ["-J", "2", "2024"], weeks: ["", "", "", "", "", ""] },
  { args: ["--iso", "2", "1701"], weeks: ["5", "6", "7", "8", "9", ""] },
  { args: ["-s", "GR", "2", "1900"], weeks: ["", "", "", "", "", ""] },
];

for (const { args: selection, weeks } of cases) {
  for (const ordinal of [false, true]) {
    for (const monday of [false, true]) {
      const args = ["-h", "-w", ...(ordinal ? ["-j"] : []), ...(monday ? ["-M"] : []), ...selection];
      test(`ncal ${args.join(" ")} respects the reform with sync/async parity`, async () => {
        let stdout = "", stderr = "";
        const result = await createNcalCommand({ limits: { maxMonths: 1 } }).execute({
          command: "ncal", args: createCommandArguments(args).args, cwd: "/", env: { LC_ALL: "C" },
          fs: createMemoryFuseFileSystem(), stdin: createBytePipe().readable,
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
          signal: new AbortController().signal,
        });
        assert.equal(result.exitCode, 0);
        assert.equal(stderr, "");
        assert.equal(stdout, evalSyncCal("ncal", args, undefined, { LC_ALL: "C" }) + "\n");
        assert.equal(stdout.split("\n")[8], "  " + weeks.map(week => " " + week.padStart(ordinal ? 3 : 2)).join(""));
      });
    }
  }
}
