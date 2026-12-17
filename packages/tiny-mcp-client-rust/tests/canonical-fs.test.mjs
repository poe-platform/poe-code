import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, FsError, writeFuseFile, readFuseFile } from "@poe-platform/safe-fs/core";
import { HttpTransport } from "tiny-mcp-client-rust";
import { createDefaultOAuthClientProvider } from "../dist/oauth/index.js";

test("HTTP OAuth persistence shares the caller's public SafeFS runtime", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const content = new TextEncoder().encode("caller-owned");
  await writeFuseFile(fs, "/retained", content);
  const transport = new HttpTransport({
    url: "https://resource.example/mcp",
    fetch: () => assert.fail("invalid storage must fail before fetching"),
    oauth: createDefaultOAuthClientProvider({
      client: { mode: "static", clientId: "test" },
      browser: {},
      authStore: {
        backend: "file",
        fileStore: { fs, filePath: "/invalid\0/session.enc", salt: "test" }
      }
    })
  });
  t.after(() => transport.dispose());
  transport.writable.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }) + "\n");
  const error = await transport.closeReason;
  assert.equal(error.code, "EINVAL");
  assert.equal(error.constructor, FsError);
  await transport.closed;
  assert.deepEqual(await readFuseFile(fs, "/retained"), content);
});
