import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createDateCommand } from "../src/commands/date/index.js";

// Original GNU coreutils 9.7 date/moname-d-y output and an invalid separator control.
test("bundled date parses May-23-2003 and rejects mixed separators", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const [input, expected] of [
      ["May-23-2003", { exitCode: 0, stdout: "2003-05-23\n", stderr: "" }],
      ["May-23 2003", { exitCode: 1, stdout: "", stderr: "date: unsupported date timezone: May-23\n" }]
    ] as const) {
      let stdout = "", stderr = "";
      const values = createCommandArguments(["--iso", "-d", input]);
      const result = await createDateCommand().execute({
        command: "date", args: values.args, argumentValues: values, cwd: "/", env: { LC_ALL: "C", TZ: "UTC0" },
        fs, stdin: toByteSource(""), signal: new AbortController().signal,
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.deepEqual({ ...result, stdout, stderr }, expected);
    }
  } finally {
    await fs.destroy();
  }
});
