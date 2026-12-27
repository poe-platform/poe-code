import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { createTransferCommand } from "./transfer.js";
import type { HttpHeaders } from "./types.js";

const cases = [
  { cookie: "__Host-session=secret; Secure; Path=", expected: "" },
  { cookie: "__Host-session=secret; Secure; Path=relative", expected: "" },
  { cookie: "__Host-session=secret; Secure; Path=/account", expected: "" },
  { cookie: "__Host-session=secret; Secure; Path=/; Domain=example.test", expected: "" },
  { cookie: "__Host-session=secret; Path=/", expected: "" },
  { cookie: "__Host-session=secret; Secure; Path=/", expected: "__Host-session=secret", path: "/" },
  { cookie: "session=secret; Secure; Path=", expected: "session=secret", path: "/account" },
  { cookie: "session=secret; Secure; Path=relative", expected: "session=secret", path: "/account" },
  { cookie: "session=secret; Secure", expected: "session=secret", path: "/account" },
];

for (const name of ["curl", "wget"]) for (const row of cases) {
  test(`${name} redirect and cookie jar: ${row.cookie}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const sent: HttpHeaders[] = [];
    let stdout = "", stderr = "", disposed = 0;
    try {
      const command = createTransferCommand({ authorize: () => true, transport: async request => {
        sent.push(request.headers);
        return { status: sent.length === 1 ? 302 : 200, statusText: "", headers: sent.length === 1
          ? [["Set-Cookie", row.cookie], ["Location", "/account/echo"]] : [],
        body: toByteSource(sent.length === 1 ? "" : "ok"), async dispose() { disposed++; } };
      } }, { name, help: "", version: "", status: code => code, parse: (_context, limits) => ({
        urls: [`https://example.test${row.path === "/account" ? "/account/set" : "/set"}`],
        data: [], headers: [], cookieJar: "/saved", keepSessionCookies: true,
        include: false, head: false, get: false, location: true, remoteName: false, fail: false,
        failWithBody: false, silent: false, showError: false, verbose: false, globoff: true,
        help: false, version: false, retries: 0, retryDelayMs: 0,
        maxTimeMs: limits.maxTimeMs, maxRedirects: limits.maxRedirects, maxFileSize: limits.maxDownloadBytes,
      }) });
      const result = await command.execute({ command: name, args: [], cwd: "/", env: {}, fs,
        stdin: toByteSource(""), signal: new AbortController().signal,
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stdout, "ok");
      assert.equal(stderr, "");
      assert.equal(sent.length, 2);
      assert.equal(disposed, 2);
      assert.ok(sent[0]!.every(([header]) => header.toLowerCase() !== "cookie"));
      assert.equal(sent[1]!.find(([header]) => header.toLowerCase() === "cookie")?.[1] ?? "", row.expected);
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/saved")),
        "# Netscape HTTP Cookie File\n" + (row.expected
          ? `example.test\tFALSE\t${row.path}\tTRUE\t0\t${row.expected.replace("=", "\t")}\n` : ""));
    } finally {
      fs.destroy();
    }
  });
}
