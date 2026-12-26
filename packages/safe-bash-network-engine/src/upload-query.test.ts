import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { collectBytes, toByteSource } from "safe-bash-contracts";
import type { CurlArguments } from "./args.js";
import { createTransferCommand } from "./transfer.js";

const fixture = JSON.parse(readFileSync(new URL("./fixtures/upload-query.json", import.meta.url), "utf8")) as {
  files: Record<string, string>;
  cases: { name: string; upload: string; url: string; stdin: string;
    expected: { method: string; url: string; body: string }[] }[];
};

for (const row of fixture.cases) test(`upload destination matches native curl: ${row.name}`, async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const [name, body] of Object.entries(fixture.files)) await writeFuseFile(fs, `/${name}`, Buffer.from(body, "base64"));
    const requests: { method: string; url: string; body: string }[] = [];
    let stdout = "", stderr = "", disposals = 0;
    const args: CurlArguments = {
      urls: [row.url], upload: row.upload, data: [], headers: [], include: false, head: false, get: false,
      location: false, remoteName: false, fail: false, failWithBody: false, silent: true, showError: false,
      verbose: false, globoff: false, help: false, version: false, retries: 0, retryDelayMs: 0,
      maxTimeMs: Infinity, maxRedirects: Infinity, maxFileSize: Infinity,
    };
    const command = createTransferCommand({ authorize: () => true, transport: async request => {
      requests.push({ method: request.method, url: request.url,
        body: Buffer.from(await collectBytes(request.body!, { maxBytes: 4096 })).toString("base64") });
      return { status: 200, statusText: "OK", headers: [], body: toByteSource("ok\n"), async dispose() { disposals++; } };
    } }, { name: "curl", help: "", version: "", status: code => code, parse: () => args });
    const result = await command.execute({ command: "curl", args: [], cwd: "/", env: {}, fs,
      stdin: toByteSource(Buffer.from(row.stdin, "base64")), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.equal(stdout, "ok\n".repeat(row.expected.length));
    assert.equal(disposals, row.expected.length);
    for (const [name, body] of Object.entries(fixture.files))
      assert.equal(Buffer.from(await readFuseFile(fs, `/${name}`)).toString("base64"), body, name);
    assert.deepEqual(requests, row.expected);
  } finally {
    await fs.destroy();
  }
});
