import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { createWgetCommand } from "./index.js";

// GNU Wget manual, Download Options: 20 tries by default; zero means
// unlimited tries. HTTP Options: at most 20 redirects by default.
for (const scenario of [
  { name: "default stops after 20 attempts", args: [], attempts: 20, success: false },
  { name: "last default attempt can succeed", args: [], attempts: 20, success: true },
  { name: "short tries counts the initial attempt", args: ["-t2"], attempts: 2, success: false },
  { name: "long tries counts the initial attempt", args: ["--tries=1"], attempts: 1, success: false },
  { name: "explicit tries can exceed the default", args: ["--tries=21"], attempts: 21, success: true },
  { name: "zero tries can exceed the default", args: ["-t0"], attempts: 21, success: true },
  { name: "host caps the default", args: [], maxRetries: 1, attempts: 2, success: false },
  { name: "host caps explicit tries", args: ["-t30"], maxRetries: 1, attempts: 2, success: false },
  { name: "host caps unlimited tries", args: ["--tries=0"], maxRetries: 1, attempts: 2, success: false },
  { name: "host can disable retries", args: [], maxRetries: 0, attempts: 1, success: false },
]) test(`wget ${scenario.name}`, async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const fs = createMemoryFuseFileSystem();
  let calls = 0, disposed = 0, stdout = "", stderr = "", settled = false;
  const attempts: number[] = [];
  const command = createWgetCommand({
    ...(scenario.maxRetries === undefined ? {} : { limits: { maxRetries: scenario.maxRetries } }),
    authorize: request => { attempts.push(request.attempt); return true; },
    transport: async () => {
      calls++;
      // A non-retryable sentinel makes an unbounded implementation fail quickly.
      if (calls > scenario.attempts) throw new Error("retry limit exceeded");
      if (!scenario.success || calls < scenario.attempts) throw Object.assign(new Error("connection reset"), { code: "ECONNRESET" });
      return { status: 200, statusText: "OK", headers: [], body: toByteSource("download"), async dispose() { disposed++; } };
    },
  });
  const pending = Promise.resolve(command.execute({
    command: "wget", args: [...scenario.args, "-O-", "https://example.test/file"], cwd: "/", env: {}, fs,
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  })).finally(() => { settled = true; });
  for (let turn = 0; turn < 200 && !settled; turn++) {
    await setImmediate();
    t.mock.timers.tick(600_000);
  }
  assert.equal(settled, true, "retry loop must finish within simulated time");
  assert.equal((await pending).exitCode, scenario.success ? 0 : 4, stderr);
  assert.equal(calls, scenario.attempts);
  assert.deepEqual(attempts, Array.from({ length: scenario.attempts }, (_, index) => index));
  assert.equal(stdout, scenario.success ? "download" : "");
  assert.equal(disposed, scenario.success ? 1 : 0);
  if (scenario.success) assert.ok(stderr.includes("100% 8 bytes"), stderr);
  else assert.ok(stderr.endsWith("wget: (4) Network transfer failed\n"), stderr);
  assert.deepEqual(await readFuseDirectory(fs, "/"), []);
});

// Recorded GNU Wget 1.21.4: a 302 self-redirect with -q -O-
// --max-redirect=2 exits 8 with empty stdout/stderr after three requests.
for (const scenario of [
  { name: "self-redirect reaches the explicit limit", args: ["-q", "--max-redirect=2"], selfRedirect: true, redirects: 3, calls: 3, code: 8 },
  { name: "follows the explicit redirect limit", args: ["--max-redirect=2"], redirects: 2, calls: 3, code: 0 },
  { name: "default rejects the 21st redirect", redirects: 21, calls: 21, code: 8 },
  { name: "default follows 20 redirects", redirects: 20, calls: 21, code: 0 },
  { name: "host can cap redirects", redirects: 2, maxRedirects: 1, calls: 2, code: 8 },
]) test(`wget ${scenario.name}`, async () => {
  const fs = createMemoryFuseFileSystem();
  let calls = 0, disposed = 0, stdout = "", stderr = "";
  const authorized: string[] = [];
  const result = await createWgetCommand({
    ...(scenario.maxRedirects === undefined ? {} : { limits: { maxRedirects: scenario.maxRedirects } }),
    authorize: request => { authorized.push(request.url); return true; },
    transport: async () => {
      const redirect = ++calls <= scenario.redirects;
      return { status: redirect ? 302 : 200, statusText: "", headers: redirect ? [["Location", `/file${scenario.selfRedirect ? 0 : calls}`] as [string, string]] : [],
        body: toByteSource(redirect ? "redirect" : "download"), async dispose() { disposed++; } };
    },
  }).execute({
    command: "wget", args: [...scenario.args ?? [], "-O-", "https://example.test/file0"], cwd: "/", env: {}, fs,
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, scenario.code, stderr);
  assert.equal(calls, scenario.calls);
  assert.equal(disposed, calls);
  assert.deepEqual(authorized, Array.from({ length: calls }, (_, index) => `https://example.test/file${scenario.selfRedirect ? 0 : index}`));
  assert.equal(stdout, scenario.code === 0 ? "download" : "");
  if (scenario.args?.includes("-q")) assert.equal(stderr, "");
  else if (scenario.code === 0) assert.ok(stderr.includes("100% 8 bytes"), stderr);
  else assert.ok(stderr.includes("Maximum redirects exceeded"), stderr);
  assert.deepEqual(await readFuseDirectory(fs, "/"), []);
});
