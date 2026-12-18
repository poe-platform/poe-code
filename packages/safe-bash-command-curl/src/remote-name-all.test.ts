import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, readFuseDirectory } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import type { NetworkLimits } from "safe-bash-network-engine/types";
import { createCurlCommand } from "./curl.js";

async function run(args: string[], limits: Partial<NetworkLimits> = {}) {
  const fs = createMemoryFuseFileSystem();
  const requests: string[] = [];
  let stdout = "", stderr = "";
  const values = createCommandArguments(args);
  const result = await createCurlCommand({ authorize: () => true, limits, transport: async request => {
    requests.push(request.url);
    return { status: 200, statusText: "OK", headers: [], body: toByteSource("ok"), async dispose() {} };
  } }).execute({
    command: "curl", args: values.args, argumentValues: values, cwd: "/", env: {}, fs,
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, fs, requests, stdout, stderr };
}

const urls = ["https://example.test/a", "https://example.test/b"];

for (const flags of [["--remote-name-all"], ["-O", "-O"]]) {
  test(`${flags.join(" ")} saves both remote filenames`, async () => {
    const result = await run([...flags, ...urls], { maxUrls: 2 });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.deepEqual(result.requests, urls);
    for (const file of ["/a", "/b"]) assert.equal(new TextDecoder().decode(await readFuseFile(result.fs, file)), "ok");
  });
}

for (const override of [["-o", "-"], ["--no-remote-name"], ["-o", "/custom"]]) {
  for (const afterUrls of [false, true]) test(`remote-name-all honors ${override.join(" ")} ${afterUrls ? "after" : "before"} URLs`, async () => {
    const result = await run(["--remote-name-all", ...(afterUrls ? [...urls, ...override] : [...override, ...urls])]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.requests, urls);
    assert.equal(result.stdout, override[1] === "/custom" ? "" : "ok");
    assert.equal(new TextDecoder().decode(await readFuseFile(result.fs, "/b")), "ok");
    await assert.rejects(readFuseFile(result.fs, "/a"), { code: "ENOENT" });
    if (override[1] === "/custom") assert.equal(new TextDecoder().decode(await readFuseFile(result.fs, "/custom")), "ok");
  });
}

for (const reset of ["--no-remote-name-all", "--next"]) test(`${reset} resets the default for following URLs`, async () => {
  const result = await run(["--remote-name-all", urls[0]!, reset, "--url", urls[1]!]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.requests, urls);
  assert.equal(result.stdout, "ok");
  assert.equal(new TextDecoder().decode(await readFuseFile(result.fs, "/a")), "ok");
  await assert.rejects(readFuseFile(result.fs, "/b"), { code: "ENOENT" });
});

test("remote-name-all applies to new URL slots and preserves earlier explicit outputs", async () => {
  const result = await run([urls[0]!, "-o", "-", "--remote-name-all", urls[1]!]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "ok");
  assert.equal(new TextDecoder().decode(await readFuseFile(result.fs, "/b")), "ok");
  assert.deepEqual(result.requests, urls);
});

for (const args of [urls, ["https://example.test/{a,b}"], [urls[0]!, "--next", "--remote-name-all", urls[1]!]]) {
  test(`remote-name-all respects maxUrls for ${args.join(" ")}`, async () => {
    const result = await run(["--remote-name-all", ...args], { maxUrls: 1 });
    assert.equal(result.exitCode, 2);
    assert.match(result.stderr, /URL count exceeds host limit/);
    assert.deepEqual(result.requests, []);
    assert.deepEqual(await readFuseDirectory(result.fs, "/"), []);
  });
}

test("remote-name-all keeps the host download limit", async () => {
  const result = await run(["--remote-name-all", urls[0]!], { maxDownloadBytes: 1 });
  assert.equal(result.exitCode, 63, result.stderr);
  assert.deepEqual(result.requests, [urls[0]]);
  assert.equal(result.stdout, "");
});
