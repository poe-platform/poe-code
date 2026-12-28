import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createFetchTransport } from "safe-bash-network-engine/fetch-transport";
import { createCurlCommand } from "./curl.js";

test("completed HTTP 200 resumes match recorded curl with the published engine", async t => {
  const ranges: (string | undefined)[] = [];
  const server = createServer((request, response) => {
    ranges.push(request.headers.range);
    if (request.url === "/partial") response.writeHead(206, { "Content-Length": "3", "Content-Range": "bytes 3-5/6" }).end("DEF");
    else {
      const body = request.url === "/longer" ? "ABCDEFG" : request.url === "/shorter" ? "ABC" : "ABCDEF";
      response.writeHead(200, { "Content-Length": String(body.length) }).end(body);
    }
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
    server.closeAllConnections();
  }));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const origin = `http://127.0.0.1:${address.port}`;
  // Recorded curl 8.10.1: ignored Range succeeds only when the full response
  // length equals the nonzero resume offset. No body bytes are downloaded.
  for (const transport of [undefined, createFetchTransport()]) {
    for (const scenario of [
      { name: "auto", options: ["-C", "-"] },
      { name: "explicit", options: ["-C", "6"] },
      { name: "fail", options: ["-C", "-", "-f"] },
      { name: "fail-with-body", options: ["-C", "-", "--fail-with-body"] },
      { name: "incomplete", file: "ABC", options: ["-C", "-"], code: 33 },
      { name: "longer", options: ["-C", "-"], code: 33 },
      { name: "shorter", options: ["-C", "-"], code: 33 },
      { name: "partial", file: "ABC", options: ["-C", "-"], status: 206, downloaded: 3 },
      { name: "zero", options: ["-C", "0"], downloaded: 6 },
    ]) {
      const fs = createMemoryFuseFileSystem();
      const file = scenario.file ?? "ABCDEF";
      await writeFuseFile(fs, "/out", new TextEncoder().encode(file));
      let stdout = "", stderr = "";
      try {
        const result = await createCurlCommand({ authorize: request => new URL(request.url).origin === origin,
          ...(transport ? { transport } : {}) }).execute({
          command: "curl", args: ["-q", "-sS", ...scenario.options, "-o", "out", "-w", "%{http_code}|%{size_download}\\n%{onerror}error\\n", `${origin}/${scenario.name}`],
          cwd: "/", env: {}, fs, stdin: toByteSource(""), signal: new AbortController().signal,
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        assert.equal(result.exitCode, scenario.code ?? 0, `${scenario.name}: ${stderr}`);
        assert.equal(stdout, `${scenario.status ?? 200}|${scenario.downloaded ?? 0}\n${scenario.code ? "error\n" : ""}`, scenario.name);
        assert.equal(stderr, scenario.code ? "curl: (33) Server does not support resuming this transfer\n" : "");
        assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), scenario.code ? file : "ABCDEF");
        assert.deepEqual(ranges.splice(0), [scenario.name === "zero" ? undefined : `bytes=${file.length}-`]);
      } finally { await fs.destroy(); }
    }
  }
});
