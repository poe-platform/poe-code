import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

// Recorded FFprobe 7.0.2-static: ordinary input errors finish the XML root.
for (const input of ["/in", "/missing", undefined]) for (const showError of [false, true]) {
  test(`bundled ffprobe finishes XML for ${input ?? "omitted input"} (show_error=${showError})`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in", new Uint8Array());
      let stdout = "", stderr = "";
      const result = await createFfprobeCommand().execute({
        command: "ffprobe", args: ["-v", "error", "-of", "xml", ...(showError ? ["-show_error"] : []),
          ...(input ? [input] : [])],
        fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
      });
      const error = input === "/missing" ? "No such file or directory" : "Invalid data found when processing input";
      // Upstream Emscripten uses ENOENT 44; Linux uses 2.
      const child = showError && input
        ? `    <error code="${input === "/missing" ? -44 : -1094995529}" string="${error}"/>\n` : "";
      assert.equal(result.exitCode, 1);
      assert.equal(stdout, '<?xml version="1.0" encoding="UTF-8"?>\n<ffprobe>\n' + child + "</ffprobe>\n");
      assert.equal(stderr, input ? `${input}: ${error}\n`
        : "You have to specify one input file.\nUse -h to get full help or, even better, run 'man ffprobe'.\n");
    } finally { await fs.destroy(); }
  });
}

for (const failure of ["cancellation", "memory denial", "writer failure"]) {
  test(`bundled ffprobe does not finish XML after ${failure}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const reason = new Error(failure);
    let writes = 0, reserved = 0;
    try {
      await assert.rejects(Promise.resolve(createFfprobeCommand().execute({
        command: "ffprobe", args: ["-v", "error", "-of", "xml", "-show_error", "/missing"],
        fs, cwd: "/", env: {}, signal: failure === "cancellation"
          ? AbortSignal.abort(reason) : new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write() { writes++; throw reason; } },
        stderr: { async write() {} },
        memoryBudget: { reserve(bytes) {
          if (failure === "memory denial") throw reason;
          reserved += bytes;
          return () => { reserved -= bytes; };
        } }
      })), error => error === reason);
      assert.equal(writes, failure === "writer failure" ? 1 : 0);
      assert.equal(reserved, 0);
    } finally { await fs.destroy(); }
  });
}
