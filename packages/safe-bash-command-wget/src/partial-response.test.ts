import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createWgetCommand } from "./index.js";

// GNU Wget 1.21.4: --tries=1 -O - with bytes 1-3/8 returns 4, stdout="".
test("wget rejects an unsolicited partial response before publishing bytes", async () => {
  let stdout = "", stderr = "", disposed = false;
  const command = createWgetCommand({ authorize: request => request.url === "https://example.test/file",
    transport: async () => ({
      status: 206, statusText: "Partial Content", headers: [["Content-Range", "bytes 1-3/8"], ["Content-Length", "3"]],
      body: toByteSource("lph"), async dispose() { disposed = true; },
    }),
  });
  const result = await command.execute({
    command: "wget", args: ["--tries=1", "-O", "-", "https://example.test/file"],
    cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 4, stderr);
  assert.equal(stdout, "");
  assert.ok(stderr.includes("Content-Range"), stderr);
  assert.ok(!stderr.includes("saved"), stderr);
  assert.equal(disposed, true);
});
