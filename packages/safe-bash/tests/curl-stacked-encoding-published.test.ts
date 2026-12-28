import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createCurlCommand } from "../src/commands/curl/index.js";
import { createFetchTransport } from "../src/commands/network/fetch-transport.js";

test("bundled curl decodes stacked Fetch encodings and retains wire-byte accounting", async () => {
  const decoded = Buffer.from("Résumé\nline two\n");
  const encoded = gzipSync(gzipSync(decoded));
  const server = createServer((_request, response) => {
    response.writeHead(200, { "Content-Encoding": "gzip, gzip", "Content-Length": String(encoded.length) }).end(encoded);
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const origin = `http://127.0.0.1:${address.port}`;
  const fs = createMemoryFuseFileSystem();
  try {
    const command = createCurlCommand({ authorize: request => new URL(request.url).origin === origin, transport: createFetchTransport() });
    for (const output of [undefined, "/response"]) {
      const stdout: Uint8Array[] = [];
      let stderr = "";
      const result = await command.execute({
        command: "curl", args: ["--compressed", "-w", "size=%{size_download}", ...(output ? ["-o", output] : []), origin],
        cwd: "/", env: {}, fs, stdin: toByteSource(""), signal: new AbortController().signal,
        stdout: { async write(bytes) { stdout.push(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(Buffer.concat(stdout), Buffer.concat([...(output ? [] : [decoded]), Buffer.from(`size=${encoded.length}`)]));
      if (output) assert.deepEqual(Buffer.from(await readFuseFile(fs, output)), decoded);
    }
  } finally {
    await fs.destroy();
    await new Promise<void>((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
      server.closeAllConnections();
    });
  }
});
