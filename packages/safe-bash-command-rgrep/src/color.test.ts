import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { createRgrepCommand } from "./index.js";

for (const color of ["always", "auto", "never"] as const) {
  test(`rgrep --color=${color} honors the palette through its published grep dependency`, async () => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/nested");
    const input = new TextEncoder().encode("needle here\nother\n");
    await writeFuseFile(fs, "/nested/input", input);
    let stdout = "", stderr = "";
    const result = await createRgrepCommand().execute({
      command: "rgrep", args: [`--color=${color}`, "-n", "needle", "nested"], cwd: "/",
      env: { LC_ALL: "C", GREP_COLORS: "mt=32:fn=34:ln=35:se=:ne" }, fs,
      stdin: toByteSource(""), stdinIsDefault: true,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      signal: new AbortController().signal,
    });
    assert.deepEqual({ ...result, stdout, stderr }, {
      exitCode: 0, stderr: "",
      stdout: color === "always"
        ? "\x1b[34mnested/input\x1b[m:\x1b[35m1\x1b[m:\x1b[32mneedle\x1b[m here\n"
        : "nested/input:1:needle here\n",
    });
    assert.deepEqual(await readFuseFile(fs, "/nested/input"), input);
  });
}
