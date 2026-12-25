import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSedCommand } from "./index.js";

// Recorded GNU sed 4.9 bytes; no reference process runs in this test.
for (const extended of [false, true]) {
  for (const locale of ["C.UTF-8", "C"]) {
    test(`sed dot excludes invalid UTF-8 in ${locale}, extended=${extended}`, async () => {
      const input = Buffer.from("61ff620ac30a800aeda0800ac3a90af09f98800aefbfbd0a", "hex");
      const expected = locale === "C.UTF-8"
        ? "58ff580ac30a800aeda0800a580a580a580a"
        : "5858580a580a580a5858580a58580a585858580a5858580a";
      const values = createCommandArguments([...(extended ? ["-E"] : []), "s/./X/g"]);
      const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
      const result = await createSedCommand().execute({
        command: "sed", args: values.args, argumentValues: values,
        cwd: "/", env: { LC_ALL: locale }, fs: createMemoryFuseFileSystem(),
        stdin: toByteSource(input), signal: new AbortController().signal,
        stdout: { async write(chunk) { stdout.push(chunk.slice()); } },
        stderr: { async write(chunk) { stderr.push(chunk.slice()); } },
      });
      assert.equal(result.exitCode, 0);
      assert.equal(Buffer.concat(stderr).length, 0);
      assert.equal(Buffer.concat(stdout).toString("hex"), expected);
    });
  }
}
