import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import type { CurlArguments } from "./args.js";
import { createTransferCommand } from "./transfer.js";

const fixture = JSON.parse(readFileSync(new URL("./fixtures/etag-save.json", import.meta.url), "utf8")) as {
  cases: { name: string; initial: string | null; status: number; etag: string | null; saved: string; compare: string }[];
};

for (const row of fixture.cases) test(`ETag save matches native curl: ${row.name}`, async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    if (row.initial !== null) await writeFuseFile(fs, "/tag", new TextEncoder().encode(row.initial));
    const requests: (string | undefined)[] = [];
    let disposals = 0;
    for (const compare of [false, true]) {
      let stdout = "", stderr = "";
      const args: CurlArguments = {
        urls: ["http://fixture.test/api"], etagSave: "tag", ...(compare ? { etagCompare: "tag" } : {}),
        data: [], headers: [], include: false, head: false, get: false,
        location: false, remoteName: false, fail: false, failWithBody: false, silent: true, showError: true,
        verbose: false, globoff: false, help: false, version: false, retries: 0, retryDelayMs: 0,
        maxTimeMs: Infinity, maxRedirects: Infinity, maxFileSize: Infinity,
      };
      const command = createTransferCommand({ authorize: () => true, transport: async request => {
        requests.push(request.headers.find(([name]) => name.toLowerCase() === "if-none-match")?.[1]);
        const etag = compare ? '"final"' : row.etag;
        return { status: compare ? 200 : row.status, statusText: "", headers: etag === null ? [] : [["ETag", etag]],
          body: toByteSource(""), async dispose() { disposals++; } };
      } }, { name: "curl", help: "", version: "", status: code => code, parse: () => args });
      const result = await command.execute({ command: "curl", args: [], cwd: "/", env: {}, fs,
        stdin: toByteSource(""), signal: new AbortController().signal,
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.deepEqual({ exitCode: result.exitCode, stdout, stderr }, { exitCode: 0, stdout: "", stderr: "" });
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/tag")), compare ? '"final"\n' : row.saved);
    }
    assert.deepEqual(requests, [undefined, row.compare]);
    assert.equal(disposals, 2);
  } finally {
    await fs.destroy();
  }
});
