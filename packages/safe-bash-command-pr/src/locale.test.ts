import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createPrCommand } from "./index.js";

async function run(args: string[], env: Record<string, string>) {
  const values = createCommandArguments(args);
  let stdout = "", stderr = "";
  const result = await createPrCommand({ clock: () => Date.UTC(2026, 0, 2, 3, 4) }).execute({
    command: "pr", args: values.args, argumentValues: values, cwd: "/", env,
    fs: createMemoryFuseFileSystem(), stdin: toByteSource("alpha\n"),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    signal: new AbortController().signal,
  });
  return { ...result, stdout, stderr };
}

for (const variable of ["LC_ALL", "LC_CTYPE", "LC_TIME", "LANG"]) {
  test(`pr -t accepts ${variable} without rejecting input`, async () => {
    assert.deepEqual(await run(["-t"], { [variable]: "de_DE.UTF-8" }), {
      exitCode: 0, stdout: "alpha\n", stderr: "",
    });
  });
}

// GNU coreutils 9.12, UTC, input timestamp 2026-01-02 03:04.
for (const [env, date] of [
  [{ LANG: "de_DE.UTF-8" }, "Freitag Januar"],
  [{ LANG: "de_DE.UTF-8", LC_TIME: "C" }, "Friday January"],
  [{ LANG: "C", LC_TIME: "C", LC_ALL: "de_DE.UTF-8" }, "Freitag Januar"],
  [{ LANG: "de_DE.UTF-8", LC_CTYPE: "C" }, "Freitag Januar"],
  [{ LANG: "C.UTF-8" }, "Friday January"],
  [{ LC_TIME: "unknown_LOCALE" }, "Friday January"],
] as [Record<string, string>, string][]) {
  test(`pr formats localized dates with ${JSON.stringify(env)}`, async () => {
    assert.deepEqual(await run(["-D", "%A %B", "-h", "report", "-l", "12", "-w", "40"], env), {
      exitCode: 0, stderr: "",
      stdout: `\n\n${date}       report       Page 1\n\n\nalpha\n\n\n\n\n\n\n`,
    });
  });
}
