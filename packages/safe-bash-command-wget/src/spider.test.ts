import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { createWgetCommand } from "./index.js";

for (const maxRetries of [0, 1]) test(`wget spider respects host retry limit ${maxRetries}`, async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/existing", new TextEncoder().encode("keep"));
  const methods: string[] = [];
  let stdout = "", stderr = "", settled = false;
  const pending = Promise.resolve(createWgetCommand({
    limits: { maxRetries }, authorize: () => true,
    transport: async request => {
      methods.push(request.method);
      assert.equal(request.responseBodyMode, "omit");
      return { status: request.method === "HEAD" ? 501 : 200, statusText: "", headers: [],
        body: { async *[Symbol.asyncIterator]() { yield assert.fail("spider must not read the body"); } }, async dispose() {},
      };
    },
  }).execute({
    command: "wget", args: ["--spider", "--tries=2", "-O", "/existing", "https://example.test/file"],
    cwd: "/", env: {}, fs, stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  })).finally(() => { settled = true; });
  for (let turn = 0; turn < 100 && !settled; turn++) {
    await setImmediate();
    t.mock.timers.tick(1000);
  }
  assert.equal(settled, true);
  assert.equal((await pending).exitCode, maxRetries ? 0 : 8, stderr);
  assert.deepEqual(methods, maxRetries ? ["HEAD", "GET"] : ["HEAD"]);
  assert.equal(stdout, "");
  assert.ok(stderr.includes(maxRetries ? "Remote file exists:" : "wget: (8) HTTP response status 501"), stderr);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/existing")), "keep");
});
