import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import type { HttpRequest, NetworkCommandsOptions } from "safe-bash-network-engine/types";
import { createWgetCommand } from "./index.js";

// GNU Wget 1.x manual: -U aliases --user-agent; -S prints response headers;
// default verbosity reports downloads, -nv prints a summary, and -q is silent.
async function run(args: string[], options: NetworkCommandsOptions = {}, files: Record<string, string> = {}, env: Record<string, string> = {}) {
  const fs = createMemoryFuseFileSystem();
  for (const [path, content] of Object.entries(files)) {
    await mkdirFusePath(fs, path.slice(0, path.lastIndexOf("/")) || "/", { recursive: true });
    await writeFuseFile(fs, path, new TextEncoder().encode(content));
  }
  const requests: HttpRequest[] = [];
  let stdout = "", stderr = "";
  const command = createWgetCommand({ authorize: () => true, transport: async request => {
    requests.push(request);
    return { status: 200, statusText: "OK", httpVersion: "1.1", headers: [["Content-Length", "4"], ["X-Test", "yes"]], body: toByteSource("data"), async dispose() {} };
  }, ...options });
  const result = await command.execute({ command: "wget", args: [...args, "-O", "-", "https://example.test/file"], cwd: "/", env, fs,
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr, fs, requests };
}

for (const args of [["-U", "my agent"], ["-Umy agent"], ["--user-agent=my agent"]]) test(`user-agent form ${args[0]}`, async () => {
  const result = await run(args);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "data");
  assert.equal(result.requests[0]!.headers.find(([name]) => name.toLowerCase() === "user-agent")?.[1], "my agent");
});

for (const args of [[], ["-v"], ["--verbose"], ["-nv"], ["--no-verbose"], ["-q"], ["-qS"]]) test(`download reporting ${args.join(" ") || "default"}`, async () => {
  const result = await run(args);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "data");
  if (args[0]?.startsWith("-q")) assert.equal(result.stderr, "");
  else if (args[0] === "-nv" || args[0] === "--no-verbose") assert.equal(result.stderr, "URL:https://example.test/file [4] -> \"-\"\n");
  else {
    assert.ok(result.stderr.includes("HTTP request sent, awaiting response... 200 OK"), result.stderr);
    assert.ok(result.stderr.includes("Saving to: '-'"), result.stderr);
    assert.ok(result.stderr.includes("100% 4 bytes"), result.stderr);
  }
});

for (const flag of ["-S", "--server-response"]) test(`${flag} reports headers without contaminating body`, async () => {
  const result = await run(["-nv", flag]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "data");
  assert.ok(result.stderr.includes("  HTTP/1.1 200 OK\n  Content-Length: 4\n  X-Test: yes\n"), result.stderr);
});

test("redirect option remains bounded by host authorization and limits", async () => {
  for (const [requested, limit, expected] of [[1, 2, 0], [0, 2, 4], [2, 0, 4]]) {
    let calls = 0;
    const result = await run([`--max-redirect=${requested}`], { limits: { maxRedirects: limit! }, transport: async () => ({
      status: ++calls === 1 ? 302 : 200, statusText: "", headers: calls === 1 ? [["Location", "/next"]] : [], body: toByteSource("data"), async dispose() {},
    }) });
    assert.equal(result.exitCode, expected, result.stderr);
    assert.equal(calls, expected === 0 ? 2 : 1);
  }
});

test("TLS options require host capability and read CA bytes only from VFS", async () => {
  const requests: HttpRequest[] = [];
  const transport = Object.assign(async (request: HttpRequest) => {
    requests.push(request);
    return { status: 200, statusText: "OK", headers: [], body: toByteSource("data"), async dispose() {} };
  }, { supportsInsecureTls: true as const, supportsRequestCa: true as const });
  const insecure = await run(["--no-check-certificate"], { transport });
  assert.equal(insecure.exitCode, 0, insecure.stderr);
  assert.equal(requests[0]!.insecure, true);
  const trusted = await run(["--ca-certificate=/ca.pem"], { transport }, { "/ca.pem": "test CA" });
  assert.equal(trusted.exitCode, 0, trusted.stderr);
  assert.equal(new TextDecoder().decode(requests[1]!.ca), "test CA");
  for (const flag of ["--no-check-certificate", "--ca-certificate=/ca.pem"]) {
    const rejected = await run([flag]);
    assert.equal(rejected.exitCode, 2);
    assert.equal(rejected.requests.length, 0);
    assert.ok(rejected.stderr.includes("Transport cannot"), rejected.stderr);
  }
});

for (const [flag, append] of [["-o", false], ["--output-file", false], ["-a", true], ["--append-output", true]] as const) test(`virtual log ${flag}`, async () => {
  const result = await run(["-nv", flag, "/log"], {}, { "/log": "old\n" });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "data");
  assert.equal(result.stderr, "");
  assert.equal(new TextDecoder().decode(await readFuseFile(result.fs, "/log")), `${append ? "old\n" : ""}URL:https://example.test/file [4] -> "-"\n`);
});

test("wgetrc reads virtual HOME, WGETRC and explicit config, with command-line precedence", async () => {
  for (const [args, files, env] of [
    [[], { "/home/.wgetrc": "user_agent = configured\nverbose = off\n" }, { HOME: "/home" }],
    [[], { "/settings": "user-agent = configured\nverbose = off\n" }, { WGETRC: "/settings" }],
    [["--config=/settings"], { "/settings": "# comment\nuseragent = configured\nverbose = off\n" }, {}],
    [["-e", "user_agent=configured", "-e", "verbose=off"], {}, {}],
  ] as const) {
    const result = await run([...args], {}, files, env);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.requests[0]!.headers.find(([name]) => name.toLowerCase() === "user-agent")?.[1], "configured");
    assert.equal(result.stderr.split("\n").length, 2);
    const overridden = await run([...args, "-Ucli", "-q"], {}, files, env);
    assert.equal(overridden.exitCode, 0, overridden.stderr);
    assert.equal(overridden.requests[0]!.headers.find(([name]) => name.toLowerCase() === "user-agent")?.[1], "cli");
    assert.equal(overridden.stderr, "");
  }
});

test("config failures are bounded and --no-config skips virtual startup files", async () => {
  const skipped = await run(["--no-config", "-q"], {}, { "/settings": "unknown=on" }, { WGETRC: "/settings" });
  assert.equal(skipped.exitCode, 0, skipped.stderr);
  for (const [args, files, limits] of [
    [["--config=/missing"], {}, {}],
    [["--config=/settings"], { "/settings": "unknown=on" }, {}],
    [["--config=/settings"], { "/settings": "verbose=maybe" }, {}],
    [["--config=/settings"], { "/settings": "#".repeat(300) }, { maxBufferBytes: 200 }],
    [["--config=/settings"], { "/settings": "# one\n# two\n" }, { maxInputLines: 1 }],
  ] as const) {
    const result = await run([...args], { limits }, files);
    assert.equal(result.exitCode, 2, result.stderr);
    assert.equal(result.requests.length, 0);
    assert.equal(result.stdout, "");
  }
});

test("response logging includes redirects and failures while preserving stdout", async () => {
  let calls = 0;
  const result = await run(["-nvS", "-o/log"], { transport: async () => ({
    status: ++calls === 1 ? 302 : 404, statusText: calls === 1 ? "Found" : "Not Found",
    headers: calls === 1 ? [["Location", "/missing"]] : [], body: toByteSource("not a successful download"), async dispose() {},
  }) });
  assert.equal(result.exitCode, 8);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  const log = new TextDecoder().decode(await readFuseFile(result.fs, "/log"));
  assert.ok(log.includes("  HTTP 302 Found\n  Location: /missing\n"), log);
  assert.ok(log.includes("  HTTP 404 Not Found\n"), log);
  assert.ok(log.includes("wget: (8) HTTP response status 404"), log);
  assert.ok(!log.includes("URL:"), log);
});

test("log failure prevents transport and reports a file error", async () => {
  const result = await run(["-o/missing/log"]);
  assert.equal(result.exitCode, 3, result.stderr);
  assert.equal(result.requests.length, 0);
  assert.equal(result.stdout, "");
  assert.ok(result.stderr.includes("Failed writing virtual output file"), result.stderr);
});

test("config selectors inside option values are not interpreted as options", async () => {
  const result = await run(["-U", "--config=/missing", "-q"], {}, {}, { HOME: "/nonexistent" });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.requests[0]!.headers.find(([name]) => name.toLowerCase() === "user-agent")?.[1], "--config=/missing");
});

for (const value of ["-1", "1.5", "no"]) test(`redirect count rejects ${value}`, async () => {
  const result = await run([`--max-redirect=${value}`]);
  assert.equal(result.exitCode, 2);
  assert.equal(result.requests.length, 0);
});
