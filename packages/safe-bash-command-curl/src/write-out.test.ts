import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createFetchTransport } from "safe-bash-network-engine/fetch-transport";
import { createCurlCommand } from "./curl.js";

test("loaded write-out formats match recorded curl through the published engine", async t => {
  const requests: string[] = [];
  const server = createServer((request, response) => {
    requests.push(`${request.method} ${request.url}`);
    response.writeHead(200, { "Content-Length": "2" }).end("OK");
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
    server.closeAllConnections();
  }));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const origin = `http://127.0.0.1:${address.port}`;
  // Recorded curl 8.10.1: only file/stdin templates discard physical CR/LF/NUL.
  for (const transport of [undefined, createFetchTransport()]) {
    for (const [template, fileStdout, literalStdout, stderr] of [
      ["%{http_code}\n", "200", "200\n", ""],
      [" \t%{http_code}\r\n\0\\n%{stderr}%{size_download}", " \t200\n", " \t200\r\n\0\n", "2"],
    ] as const) {
      for (const source of ["file", "stdin", "literal"]) {
        const fs = createMemoryFuseFileSystem();
        const bytes = new TextEncoder().encode(template);
        await writeFuseFile(fs, "/format", bytes);
        let stdout = "", actualStderr = "";
        const args = ["-q", "-sS", "-o", "out", "-w", source === "file" ? "@format" : source === "stdin" ? "@-" : template, `${origin}/data`];
        const originalArgs = [...args];
        const env = {};
        try {
          const result = await createCurlCommand({ authorize: request => new URL(request.url).origin === origin,
            ...(transport ? { transport } : {}) }).execute({
            command: "curl", args, cwd: "/", env, fs, stdin: toByteSource(bytes), signal: new AbortController().signal,
            stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
            stderr: { async write(chunk) { actualStderr += new TextDecoder().decode(chunk); } },
          });
          assert.equal(result.exitCode, 0, actualStderr);
          assert.equal(stdout, source === "literal" ? literalStdout : fileStdout);
          assert.equal(actualStderr, stderr);
          assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), "OK");
          assert.deepEqual(await readFuseFile(fs, "/format"), bytes);
          assert.deepEqual(requests.splice(0), ["GET /data"]);
          assert.deepEqual(args, originalArgs);
          assert.deepEqual(env, {});
        } finally { await fs.destroy(); }
      }
    }
  }
});
