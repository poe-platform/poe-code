import assert from "node:assert/strict";
import { it } from "vitest";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-platform/safe-fs/core";
import { isAbsolutePath } from "@poe-platform/safe-fs/runtime-core";
import { AcpClient } from "./client.js";
import type { JsonRpcRequestHandler } from "./jsonrpc-message-layer.js";
import { isAbsolute } from "./platform.workerd.js";

it("uses the caller's public filesystem runtime for portable ACP file requests", async () => {
  assert.equal(isAbsolute, isAbsolutePath, "The Worker path helper must come from the public SafeFS runtime");
  const fs = createMemoryFuseFileSystem();
  const requests = new Map<string, JsonRpcRequestHandler>();
  let writes = 0;
  new AcpClient({
    transport: {
      onRequest(method: string, handler: JsonRpcRequestHandler) { requests.set(method, handler); },
      onNotification() {},
      sendNotification() {},
      async sendRequest() { throw new Error("Unexpected outgoing request"); },
    },
    clientCapabilities: { fs: { readTextFile: true, writeTextFile: true } },
    fsHandler: {
      async readTextFile({ path }) { return new TextDecoder().decode(await readFuseFile(fs, path)); },
      async writeTextFile({ path, content }) {
        writes++;
        await writeFuseFile(fs, path, new TextEncoder().encode(content));
      },
    },
  });
  try {
    const write = requests.get("fs/write_text_file")!;
    const read = requests.get("fs/read_text_file")!;
    const params = { sessionId: "session", path: "/café.md", content: "# Hello 🌍" };
    assert.deepEqual(await write(params, { id: 1, method: "fs/write_text_file" }), {});
    assert.deepEqual(await read(params, { id: 2, method: "fs/read_text_file" }), { content: params.content });
    await assert.rejects(async () => write({ ...params, path: "relative.md" }, { id: 3, method: "fs/write_text_file" }), /absolute path/);
    assert.equal(writes, 1, "Invalid paths must not reach the caller's filesystem handler");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, params.path)), params.content);
  } finally {
    await fs.destroy();
  }
});
