import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { cookieJar, learnCookies, type Cookie } from "./cookies.js";
import { createTransferCommand } from "./transfer.js";
import type { HttpHeaders } from "./types.js";

// Recorded curl/libpsl behavior: public, private, wildcard and exception rules.
const cases = [
  { origin: "a.co.uk", target: "b.co.uk", domain: "co.uk", accepted: false },
  { origin: "a.com.au", target: "b.com.au", domain: ".com.au", accepted: false },
  { origin: "alice.github.io", target: "bob.github.io", domain: "github.io", accepted: false },
  { origin: "alice.blogspot.com", target: "bob.blogspot.com", domain: "blogspot.com", accepted: false },
  { origin: "a.b.ck", target: "c.b.ck", domain: "b.ck", accepted: false },
  { origin: "a.co.uk.", target: "b.co.uk.", domain: "co.uk.", accepted: false },
  { origin: "a.example.co.uk", target: "b.example.co.uk", domain: "example.co.uk", accepted: true },
  { origin: "a.alice.github.io", target: "b.alice.github.io", domain: "alice.github.io", accepted: true },
  { origin: "a.www.ck", target: "b.www.ck", domain: "www.ck", accepted: true },
  { origin: "a.example.co.uk.", target: "b.example.co.uk.", domain: "example.co.uk.", accepted: true },
];

for (const row of cases) test(`response cookie admission and jar: Domain=${row.domain}`, () => {
  const cookies: Cookie[] = [];
  learnCookies(cookies, [["Set-Cookie", `sid=shared; Domain=${row.domain}; Path=/`]], new URL(`https://${row.origin}/set`), 4096);
  assert.equal(cookies.length, row.accepted ? 1 : 0);
  assert.equal(cookieJar(cookies), "# Netscape HTTP Cookie File\n" + (row.accepted
    ? `.${row.domain}\tTRUE\t/\tFALSE\t0\tsid\tshared\n` : ""));
});

const redirects = [
  ...cases.map(row => ({ ...row, cookie: `sid=shared; Domain=${row.domain}; Path=/`,
    expectedCookie: row.accepted ? "sid=shared" : "", subdomains: row.accepted })),
  ...["co.uk", "github.io", "b.ck", "com", "test"].flatMap(domain => [domain, `child.${domain}`].map(target => ({
    origin: domain, target, domain, cookie: `sid=shared; Domain=${domain}; Path=/`,
    accepted: true, subdomains: false, expectedCookie: target === domain ? "sid=shared" : "",
  }))),
  ...["a.example.test", "b.example.test"].map(target => ({
    origin: "a.example.test", target, domain: "a.example.test", cookie: "sid=shared; Path=/",
    accepted: true, subdomains: false, expectedCookie: target === "a.example.test" ? "sid=shared" : "",
  })),
];

for (const row of redirects) for (const name of ["curl", "wget"]) {
  test(`${name} cookie redirect ${row.origin} -> ${row.target}: ${row.cookie}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const urls = [`https://${row.origin}/set`, `https://${row.target}/echo`];
    const authorized: string[] = [];
    const sent: HttpHeaders[] = [];
    let disposed = 0, stdout = "", stderr = "";
    const command = createTransferCommand({
      authorize: request => { authorized.push(request.url); return urls.includes(request.url); },
      transport: async request => {
        assert.equal(request.url, urls[sent.length]);
        sent.push(request.headers);
        return { status: sent.length === 1 ? 302 : 200, statusText: "", headers: sent.length === 1
          ? [["Set-Cookie", row.cookie], ["Location", urls[1]!]] : [],
        body: toByteSource(""), async dispose() { disposed++; } };
      },
    }, {
      name, help: "", version: "", status: code => code,
      parse: (_context, limits) => ({
        urls: [urls[0]!], data: [], headers: [], cookieJar: "/jar", keepSessionCookies: true,
        include: false, head: false, get: false, location: true, remoteName: false, fail: false,
        failWithBody: false, silent: false, showError: false, verbose: false, globoff: true,
        help: false, version: false, retries: 0, retryDelayMs: 0, maxTimeMs: limits.maxTimeMs,
        maxRedirects: limits.maxRedirects, maxFileSize: limits.maxDownloadBytes,
      }),
    });
    try {
      const result = await command.execute({ command: name, args: [], cwd: "/", env: {}, fs,
        signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stdout, "");
      assert.equal(stderr, "");
      assert.deepEqual(authorized, urls);
      assert.equal(disposed, 2);
      assert.equal(sent[1]!.find(([header]) => header.toLowerCase() === "cookie")?.[1] ?? "", row.expectedCookie);
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/jar")), "# Netscape HTTP Cookie File\n" + (row.accepted
        ? `${row.subdomains ? "." : ""}${row.domain}\t${row.subdomains ? "TRUE" : "FALSE"}\t/\tFALSE\t0\tsid\tshared\n` : ""));
    } finally { fs.destroy(); }
  });
}

for (const domain of ["co.uk", "github.io", "b.ck", "com", "test"]) {
  test(`a public suffix equal to the response host becomes host-only: ${domain}`, () => {
    const cookies: Cookie[] = [];
    learnCookies(cookies, [["Set-Cookie", `sid=shared; Domain=${domain}; Path=/`]], new URL(`https://${domain}/set`), 4096);
    assert.equal(cookies.length, 1);
    assert.equal(cookies[0]!.domain, domain);
    assert.equal(cookies[0]!.subdomains, false);
  });
}
