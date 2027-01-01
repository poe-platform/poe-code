import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createDfCommand, evalSyncDf } from "./index.js";

// At the boundary, used * 100 = total * 21 + 5, so the ceiling is 22.
const total = 4503599627370495;
const cases: [string, number | null, number | null, string][] = [
  ["below boundary", 945755921747803, 3557843705622692, "21%"],
  ["just above boundary", 945755921747804, 3557843705622691, "22%"],
  ["above boundary", 945755921747805, 3557843705622690, "22%"],
  ["unknown usage", null, 10, "-"],
  ["unknown availability", 10, null, "-"],
  ["zero denominator", 10, -10, "-"],
  ["empty", 0, 10, "0%"],
  ["full", total, 0, "100%"],
  ["negative availability", 600, -100, "120%"],
  ["negative denominator", 600, -700, "-"],
  ["fractional counters", 0.5, 1, "34%"],
];

for (const [name, used, available, percent] of cases) {
  test(`df percentages: ${name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const command = createDfCommand({ mounts: [Object.freeze({
      source: "disk", fstype: "fixture", target: "/",
      totalBytes: total, usedBytes: used, availableBytes: available,
      totalInodes: total, usedInodes: used, availableInodes: available,
    })] });
    const args = ["-B1", "--output=pcent,ipcent", "/"];
    const env = { LC_ALL: "C" };
    const expected = `Use% IUse%\n${percent.padStart(4)} ${percent.padStart(5)}\n`;
    let stdout = "", stderr = "";
    const result = await command.execute({
      command: "df", args: createCommandArguments(args).args, cwd: "/", env, fs,
      stdin: toByteSource(""), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.deepEqual({ ...result, stdout, stderr }, { exitCode: 0, stdout: expected, stderr: "" });
    assert.equal(evalSyncDf(args, "/", env, () => assert.fail("unexpected inspection"), command.execute), expected);
  });
}
