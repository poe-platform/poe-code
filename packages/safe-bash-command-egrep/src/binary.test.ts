import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createEgrepCommand } from "./index.js";

// GNU grep 3.11 -E: binary selection, explicit text output, and a nonmatch.
for (const [flags, hex, stdout, stderr, code] of [
  [[], "61310a00620a", "", "egrep: (standard input): binary file matches\n", 0],
  [["-a"], "ff613100620a", "ff613100620a", "", 0],
  [[], "ff620a", "", "", 1],
] as const) test(`standalone egrep binary input ${hex} ${flags.join(" ")}`, async () => {
  const args = createCommandArguments([...flags, "a[0-9]"]);
  const out: Uint8Array[] = [], err: Uint8Array[] = [];
  const result = await createEgrepCommand().execute({
    command: "egrep", args: args.args, argumentValues: args, cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), stdin: toByteSource(Buffer.from(hex, "hex")),
    signal: new AbortController().signal,
    stdout: { async write(bytes) { out.push(bytes.slice()); } },
    stderr: { async write(bytes) { err.push(bytes.slice()); } },
  });
  assert.deepEqual({ code: result.exitCode, stdout: Buffer.concat(out).toString("hex"), stderr: Buffer.concat(err).toString() },
    { code, stdout, stderr });
});
