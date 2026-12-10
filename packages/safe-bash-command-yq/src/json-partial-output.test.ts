import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createMikeYqCommand } from "./mike.js";

for (const file of [false, true]) {
  for (const mode of ["eval", "eval-all", "inplace"] as const) {
    if (mode === "inplace" && !file) continue;
    test(`JSON parse failures preserve completed output: file=${file}, mode=${mode}`, async () => {
      const fs = createMemoryFuseFileSystem();
      const input = new TextEncoder().encode("1\n[0x10]\n");
      await writeFuseFile(fs, "/input.json", input);
      let stdout = "", stderr = "";
      const result = await createMikeYqCommand().execute({ command: "yq",
        ...createCommandArguments([mode === "eval-all" ? "eval-all" : "eval", "-p=json", "-ojson", "-I0", ...(mode === "inplace" ? ["-i"] : []), ".", ...(file ? ["/input.json"] : [])]),
        cwd: "/", env: {}, fs: fs, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() { yield input; } },
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 1);
      assert.equal(stdout, mode === "eval" ? "1\n" : "");
      assert.ok(stderr.includes("bad file"), stderr);
      assert.deepEqual(await readFuseFile(fs, "/input.json"), input);
    });
  }
  for (const [limits, expected] of [[{ maxDocuments: 1 }, "maxDocuments"], [{ maxOutputBytes: 2 }, "maxOutputBytes"]] as const) {
    test(`JSON partial output obeys ${expected}: file=${file}`, async () => {
      const fs = createMemoryFuseFileSystem(), input = new TextEncoder().encode("1\n2\n[0x10]\n");
      await writeFuseFile(fs, "/input.json", input);
      let stdout = "", stderr = "";
      const result = await createMikeYqCommand({ limits }).execute({ command: "yq",
        ...createCommandArguments(["-p=json", "-ojson", "-I0", ".", ...(file ? ["/input.json"] : [])]),
        cwd: "/", env: {}, fs: fs, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() { yield input; } },
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 1);
      assert.equal(stdout, "1\n");
      assert.ok(stderr.includes(expected), stderr);
    });
  }
}
