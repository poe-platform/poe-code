import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createBaseCommand } from "./base.js";

// GNU coreutils 9.4 output/status; the reported usage cases also match 9.11.
const cases: { args: string[]; input: string; stdout: string; exitCode: number }[] =
  JSON.parse(readFileSync(new URL("./basenc-usage-cases.json", import.meta.url), "utf8"));

for (const command of ["basenc", "base32", "base64"] as const) {
  const controls = command === "basenc" ? cases : ["-x", "-w", "-wno", "-w-1", "--decode=bad"].map(arg => ({
    args: [arg], input: "4142", stdout: "", exitCode: 2,
  }));
  for (const item of controls) test(`${command} usage status: ${item.args.join(" ")}`, async () => {
    let stdout = "", stderr = "";
    const result = await createBaseCommand(command, Infinity).execute({
      command, ...createCommandArguments(item.args), cwd: "/", env: {},
      fs: createMemoryFuseFileSystem(), stdin: toByteSource(item.input),
      signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.deepEqual([result.exitCode, stdout], [item.exitCode, item.stdout]);
    assert.equal(stderr.length > 0, item.exitCode !== 0);
  });
}
