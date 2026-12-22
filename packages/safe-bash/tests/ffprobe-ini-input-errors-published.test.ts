import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

// Recorded FFprobe 7.0.2-static: exit 1 still completes the INI header.
for (const args of [["/in"], ["/missing"], [], ["-show_error"]]) {
  test(`bundled ffprobe retains the INI header for ${JSON.stringify(args)}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in", new Uint8Array());
      let stdout = "", stderr = "";
      const result = await createFfprobeCommand().execute({
        command: "ffprobe", args: ["-v", "error", "-of", "ini", ...args],
        fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
      });
      assert.equal(result.exitCode, 1);
      assert.equal(stdout, "# ffprobe output\n\n");
      assert.equal(stderr, args[0] === "/in" ? "/in: Invalid data found when processing input\n"
        : args[0] === "/missing" ? "/missing: No such file or directory\n"
        : "You have to specify one input file.\nUse -h to get full help or, even better, run 'man ffprobe'.\n");
    } finally { await fs.destroy(); }
  });
}
