import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createCurlCommand } from "../src/commands/curl/index.js";

test("bundled curl accepts explicit direct routing after host authorization", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const events: string[] = [];
    let stdout = "", stderr = "";
    const command = createCurlCommand({
      limits: { maxUrls: 1, maxBufferBytes: 4096 },
      authorize: () => { events.push("authorize"); return true; },
      transport: Object.assign(async () => {
        events.push("request");
        return { status: 200, statusText: "OK", headers: [], body: toByteSource("x".repeat(1024)), async dispose() {} };
      }, { direct: true as const }),
    });
    const result = await command.execute({
      command: "curl", args: ["-fsS", "--noproxy", "*", "http://127.0.0.1:8080/1024"], cwd: "/", env: {}, fs,
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stdout, "x".repeat(1024));
    assert.deepEqual(events, ["authorize", "request"]);
  } finally { await fs.destroy(); }
});
