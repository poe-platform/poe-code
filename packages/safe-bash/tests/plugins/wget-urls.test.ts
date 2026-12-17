import assert from "node:assert/strict";
import test from "node:test";
import { readFuseDirectory, readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { toByteSource } from "../../src/contracts/index.js";
import { wgetCommands } from "../../src/commands/wget/index.js";

test("bundled wget downloads scheme-less and explicit HTTP(S) URLs into virtual files", async t => {
  const fs = createMemoryFuseFileSystem();
  const authorized: string[] = [], requests: string[] = [];
  const shell = new Shell({ fs }).use(wgetCommands({
    authorize: request => { authorized.push(request.url); return true; },
    transport: async request => {
      requests.push(request.url);
      return { status: 200, statusText: "OK", headers: [], body: toByteSource("download"), async dispose() {} };
    },
  }));
  t.after(() => shell.dispose());
  for (const [input, expected] of [
    ["example.test/bare", "http://example.test/bare"],
    ["example.test:8080/port", "http://example.test:8080/port"],
    ["http://example.test/http", "http://example.test/http"],
    ["https://example.test/https", "https://example.test/https"],
  ]) {
    const result = await shell.exec(`wget ${input}`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes("saved"), result.stderr);
    assert.equal(authorized.at(-1), expected);
    assert.equal(requests.at(-1), expected);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, new URL(expected!).pathname)), "download");
  }
  assert.equal(requests.length, 4);
});

test("bundled wget rejects non-HTTP protocols before authorization or filesystem writes", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(wgetCommands({
    authorize: () => { assert.fail("unsupported protocol reached authorization"); },
    transport: async () => { assert.fail("unsupported protocol reached transport"); },
  }));
  t.after(() => shell.dispose());
  for (const url of ["ftp://example.test/file", "ftps://example.test/file", "file:///etc/passwd"]) {
    const result = await shell.exec(`wget ${url}`);
    assert.equal(result.exitCode, 2, result.stderr);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes("Only HTTP and HTTPS are supported"), result.stderr);
  }
  assert.deepEqual(await readFuseDirectory(fs, "/"), []);
});

test("bundled wget keeps authorization and download limits for scheme-less URLs", async t => {
  for (const allowed of [false, true]) {
    const fs = createMemoryFuseFileSystem();
    let requests = 0;
    const shell = new Shell({ fs }).use(wgetCommands({
      authorize: () => allowed,
      limits: { maxDownloadBytes: 1 },
      transport: async () => {
        requests++;
        return { status: 200, statusText: "OK", headers: [], body: toByteSource("too large"), async dispose() {} };
      },
    }));
    t.after(() => shell.dispose());
    const result = await shell.exec("wget -O - example.test/file");
    assert.equal(result.exitCode, 4, result.stderr);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes(allowed ? "download byte limit" : "Network access denied"), result.stderr);
    assert.equal(requests, allowed ? 1 : 0);
    assert.deepEqual(await readFuseDirectory(fs, "/"), []);
  }
});
