import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { createWgetCommand } from "./index.js";

for (const explicit of [false, true]) test(`wget Content-Disposition respects explicit output=${explicit}`, async () => {
  const fs = createMemoryFuseFileSystem();
  let stdout = "", stderr = "";
  const command = createWgetCommand({ authorize: () => true, transport: async () => ({
    status: 200, statusText: "OK", headers: [["Content-Disposition", "attachment; filename=plain; filename*=UTF-8''caf%C3%A9%3Bfinal.txt"]],
    body: toByteSource("download"), async dispose() {},
  }) });
  const result = await command.execute({ command: "wget", args: ["-q", "--content-disposition",
    ...(explicit ? ["-O", "chosen.txt"] : ["-P", "downloads"]), "https://example.test/file"],
    cwd: "/", env: {}, fs, stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stdout, "");
  assert.equal(stderr, "");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, explicit ? "/chosen.txt" : "/downloads/café;final.txt")), "download");
});
