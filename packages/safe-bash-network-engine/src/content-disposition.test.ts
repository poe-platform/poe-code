import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory, readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { createTransferCommand } from "./transfer.js";

// Recorded with GNU Wget 1.21.4 --content-disposition: status 0, empty stdout,
// response body saved under these names. No native process is needed in tests.
for (const [disposition, filename] of [
  ['attachment; filename="report; final.txt"', "report; final.txt"],
  ["attachment; filename*=UTF-8''caf%C3%A9.txt", "café.txt"],
  ["attachment; filename=plain.txt; filename*=UTF-8'en'caf%C3%A9.txt", "café.txt"],
  ["attachment; filename*=UTF-8''caf%C3%A9.txt; filename=plain.txt", "café.txt"],
  ['attachment; filename="report.txt"', "report.txt"],
  ['attachment; filename="../nested/report.txt"', "report.txt"],
  ['attachment; filename="unterminated', "file"],
  // RFC 6266/5987 parameters: quoting, case-insensitive names, Latin-1, and
  // invalid extended values falling back to a usable plain filename.
  ['attachment; note="ignore; filename=wrong"; FILENAME = "report.txt"', "report.txt"],
  ['attachment; filename="a\\";b.txt"', 'a";b.txt'],
  ["attachment; filename*=ISO-8859-1''caf%E9.txt", "café.txt"],
  ["attachment; filename=plain.txt; filename*=UTF-8''bad%ZZ", "plain.txt"],
  ["attachment; filename*=UTF-8''%FF; filename=plain.txt", "plain.txt"],
  ["attachment; filename*=unknown''name; filename=plain.txt", "plain.txt"],
  // Preserve the sandbox's basename-only policy after extended decoding too.
  ["attachment; filename*=UTF-8''..%2Fnested%2Freport.txt", "report.txt"],
  ["attachment; filename*=UTF-8''..%5Creport.txt", "report.txt"],
  ["attachment; filename*=UTF-8''bad%00name", "file"],
] as const) test(`download Content-Disposition: ${disposition}`, async () => {
  const fs = createMemoryFuseFileSystem();
  let stdout = "", stderr = "", disposed = 0;
  const command = createTransferCommand({ authorize: () => true, transport: async () => ({
    status: 200, statusText: "OK", headers: [["Content-Disposition", disposition]],
    body: toByteSource("payload"), async dispose() { disposed++; },
  }) }, {
    name: "wget", help: "", version: "", status: code => code,
    parse: (_context, limits) => ({
      urls: ["https://example.test/file"], data: [], headers: [], include: false, head: false, get: false,
      location: true, remoteName: true, fail: true, failWithBody: false, silent: false, showError: false,
      verbose: false, globoff: true, help: false, version: false, retries: 0, retryDelayMs: 0,
      maxTimeMs: limits.maxTimeMs, maxRedirects: limits.maxRedirects, maxFileSize: limits.maxDownloadBytes,
      outputDirectory: "/downloads", download: { spider: false, resume: false, noClobber: false, contentDisposition: true },
    }),
  });
  const result = await command.execute({ command: "wget", args: [], cwd: "/", env: {}, fs,
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stdout, "");
  assert.equal(stderr, "");
  assert.equal(disposed, 1);
  assert.deepEqual((await readFuseDirectory(fs, "/downloads")).map(entry => entry.name), [new TextEncoder().encode(filename)]);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, `/downloads/${filename}`)), "payload");
});
