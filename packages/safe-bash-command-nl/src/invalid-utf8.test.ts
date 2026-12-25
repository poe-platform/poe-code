import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createNlCommand } from "./index.js";

// Recorded GNU nl 9.7/9.10 bytes; no reference process runs in this test.

  for (const locale of ["C.UTF-8", "C"]) {
    test(`nl dot excludes invalid UTF-8 in ${locale}`, async () => {
      const input = Buffer.from("ff0ac30ac3a90a610a", "hex");
      const expected = locale === "C.UTF-8" ? "2020ff0a2020c30a317cc3a90a327c610a" : "317cff0a327cc30a2020c3a90a337c610a";
      const values = createCommandArguments(["-w1", "-s|", "-bp^.$"]);
      const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
      const result = await createNlCommand().execute({
        command: "nl", args: values.args, argumentValues: values,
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

