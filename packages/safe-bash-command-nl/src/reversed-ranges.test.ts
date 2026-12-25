import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createNlCommand } from "./index.js";

// GNU nl 9.7/9.10 regression bytes, with mixed/negated controls recorded on 9.4.
// All use the C locale; no native process runs in CI.
for (const [pattern, expected] of [
  ["[z-a]", "20202020202020610a2020202020202061620a2020202020202061610a20202020202020c3a90a"],
  ["[z-aa]", "20202020203109610a2020202020320961620a2020202020330961610a20202020202020c3a90a"],
  ["[^z-a]", "20202020203109610a2020202020320961620a2020202020330961610a20202020203409c3a90a"],
] as const) {
  for (const [section, delimiter] of [["b", ""], ["h", "\\:\\:\\:\n"], ["f", "\\:\n"]] as const) {
    test(`nl ${section} treats reversed ranges as empty: ${pattern}`, async () => {
      const values = createCommandArguments([`-${section}`, `p${pattern}`]);
      const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
      const result = await createNlCommand().execute({
        command: "nl", args: values.args, argumentValues: values,
        cwd: "/", env: { LC_ALL: "C", TZ: "UTC0" }, fs: createMemoryFuseFileSystem(),
        stdin: toByteSource(Buffer.concat([Buffer.from(delimiter), Buffer.from("610a61620a61610ac3a90a", "hex")])),
        signal: new AbortController().signal,
        stdout: { async write(chunk) { stdout.push(chunk.slice()); } },
        stderr: { async write(chunk) { stderr.push(chunk.slice()); } },
      });
      assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
      assert.equal(Buffer.concat(stderr).length, 0);
      assert.equal(Buffer.concat(stdout).toString("hex"), (delimiter ? "0a" : "") + expected);
    });
  }
}
