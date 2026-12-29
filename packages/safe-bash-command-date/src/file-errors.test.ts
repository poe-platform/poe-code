import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createDateCommand } from "./index.js";

async function run(input: string, file: string, timezone: string, chunkSize: number, debug = false) {
  const fs = createMemoryFuseFileSystem();
  const bytes = new TextEncoder().encode(input);
  if (file !== "-") await writeFuseFile(fs, file, bytes);
  const stdin = async function* () {
    for (let offset = 0; offset < bytes.length; offset += chunkSize) yield bytes.subarray(offset, offset + chunkSize);
  };
  const values = createCommandArguments([...(debug ? ["--debug"] : []), "-f", file, "+%FT%T%:z"]);
  let stdout = "", stderr = "";
  try {
    const result = await createDateCommand().execute({
      command: "date", args: values.args, argumentValues: values, cwd: "/", fs,
      env: { TZ: timezone, LC_ALL: "C" }, stdin: file === "-" ? stdin() : toByteSource(""),
      signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    return { ...result, stdout, stderr };
  } finally { await fs.destroy(); }
}

// Recorded GNU date 9.4 stdout/status; diagnostics must identify each failed record.
for (const [timezone, records, stdout, failures, reason] of [
  ["UTC", ["2024-02-29", "2023-02-29", "2024-03-01", "2024-04-31", "2024-05-01"],
    "2024-02-29T00:00:00+00:00\n2024-03-01T00:00:00+00:00\n2024-05-01T00:00:00+00:00\n",
    ["2023-02-29", "2024-04-31"], "invalid calendar date or time"],
  ["America/New_York", ["2024-03-10 01:30:00", "2024-03-10 02:30:00", "2024-03-10 03:30:00", "2024-03-10 02:45:00", "2024-03-10 04:30:00"],
    "2024-03-10T01:30:00-05:00\n2024-03-10T03:30:00-04:00\n2024-03-10T04:30:00-04:00\n",
    ["2024-03-10 02:30:00", "2024-03-10 02:45:00"], "nonexistent local time in virtual TZ"],
] as const) {
  for (const file of ["-", "/dates"]) for (const chunkSize of file === "-" ? [1, 7, 65536] : [65536]) {
    test(`date identifies interleaved failures in ${timezone} from ${file}, chunk size ${chunkSize}`, async () => {
      const result = await run(records.join("\n"), file, timezone, chunkSize);
      assert.equal(result.stdout, stdout);
      assert.equal(result.exitCode, 1);
      assert.deepEqual(result.stderr.split("\n").filter(Boolean), failures.map(input => `date: ${reason}: ${input}`));
    });
  }
}

for (const file of ["-", "/dates"]) {
  test(`date diagnoses only the logical input before NUL from ${file}`, async () => {
    assert.deepEqual(await run("2023-02-29\0ignored\r\n  bad  \0hidden\n@0.5", file, "UTC", 1), {
      exitCode: 1, stdout: "1970-01-01T00:00:00+00:00\n",
      stderr: "date: invalid calendar date or time: 2023-02-29\ndate: unsupported or invalid date: bad\n",
    });
  });
}

test("date escapes control bytes in failed calendar records", async () => {
  assert.deepEqual(await run("2023-02-29 (\x1b[31m)\r\n@0\r\n", "-", "UTC", 7), {
    exitCode: 1, stdout: "1970-01-01T00:00:00+00:00\n",
    stderr: "date: invalid calendar date or time: 2023-02-29 (\\033[31m)\\r\n",
  });
});

test("date keeps debug traces and continues after attributed calendar failures", async () => {
  const result = await run("2023-02-29\0hidden\n@0\n", "-", "UTC", 1, true);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "1970-01-01T00:00:00+00:00\n");
  assert.ok(result.stderr.includes('date: input: "2023-02-29"\n'));
  assert.ok(result.stderr.includes("date: invalid calendar date or time: 2023-02-29\n"));
  assert.ok(result.stderr.includes("date: final: 0.000000000 (epoch-seconds)\n"));
  assert.ok(!result.stderr.includes("hidden"));
});
