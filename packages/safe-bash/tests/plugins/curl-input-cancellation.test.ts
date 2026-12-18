import assert from "node:assert/strict";
import test from "node:test";
import { createCurlCommand } from "../../src/commands/curl/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { toByteSource } from "../../src/contracts/io.js";
import { registerInternalYieldCheckpoint } from "../../src/contracts/yield.js";

test("bundled curl inherits CPU cancellation while parsing options", async t => {
  const controller = new AbortController();
  const reason = new Error("CPU budget exhausted");
  const checkpoint = t.mock.fn(() => { controller.abort(reason); throw reason; });
  registerInternalYieldCheckpoint(controller.signal, checkpoint);
  const authorize = t.mock.fn(() => true);
  const transport = t.mock.fn(async () => ({ status: 200, statusText: "OK", headers: [],
    body: toByteSource("response"), async dispose() {} }));
  const write = t.mock.fn(async () => {});
  const command = createCurlCommand({ limits: { maxBufferBytes: 32768 }, authorize, transport });
  await assert.rejects(async () => command.execute({
    command: "curl", args: [...Array<string>(1024).fill("--silent"), "https://example.test/a"],
    cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), signal: controller.signal,
    stdin: toByteSource(""), stdout: { write }, stderr: { write },
  }), error => error === reason);
  assert.equal(checkpoint.mock.callCount(), 1);
  assert.equal(authorize.mock.callCount(), 0);
  assert.equal(transport.mock.callCount(), 0);
  assert.equal(write.mock.callCount(), 0);
});
