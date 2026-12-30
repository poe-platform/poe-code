import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts";
import { createMoreCommand, createMoreCommands } from "./index.js";

for (const command of [createMoreCommand(), createMoreCommands()[0]!]) {
  for (const option of ["-s", "--squeeze"]) {
    for (const file of [false, true]) {
      test(`more ${option} squeezes CRLF and mixed blank runs through its published engine (${file ? "file" : "stdin"})`, async t => {
        const fs = createMemoryFuseFileSystem();
        t.after(() => fs.destroy());
        const input = "head\r\n\r\n\r\nmiddle\n\n\r\ntail\r\n \r\n\t\r\n";
        await writeFuseFile(fs, "/input", new TextEncoder().encode(input));
        let stdout = "", stderr = "";
        const result = await command.execute({
          command: "more", args: [option, ...(file ? ["/input"] : [])], cwd: "/", env: {}, fs,
          signal: new AbortController().signal, stdin: toByteSource(input),
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        assert.deepEqual({ ...result, stdout, stderr }, {
          exitCode: 0, stderr: "",
          stdout: (file ? "::::::::::::::\n/input\n::::::::::::::\n" : "")
            + "head\r\n\r\nmiddle\n\ntail\r\n \r\n\t\r\n",
        });
      });
    }
  }
}
