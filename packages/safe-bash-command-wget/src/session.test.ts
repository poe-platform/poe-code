import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import type { HttpHeaders, NetworkCommandsOptions } from "safe-bash-network-engine/types";
import { createWgetCommand } from "./index.js";

async function run(args: string[], options: NetworkCommandsOptions, files: Record<string, string> = {}) {
  const fs = createMemoryFuseFileSystem();
  for (const [path, content] of Object.entries(files)) await writeFuseFile(fs, path, new TextEncoder().encode(content));
  let stdout = "", stderr = "";
  const result = await createWgetCommand({ authorize: () => true, ...options }).execute({
    command: "wget", args, cwd: "/", env: {}, fs, stdin: toByteSource("unused stdin"), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr, fs };
}

// GNU Wget manual: cookies are enabled by default, jars use Netscape format,
// and session cookies are saved only with --keep-session-cookies.
for (const disabled of [false, true]) test(`wget cookie session disabled=${disabled}`, async () => {
  const cookies: (string | undefined)[] = [];
  const result = await run([...(disabled ? ["--no-cookies"] : []), "-O-", "https://example.test/login", "https://example.test/data"], {
    transport: async request => {
      cookies.push(request.headers.find(([name]) => name === "Cookie")?.[1]);
      return { status: 200, statusText: "OK", headers: [["Set-Cookie", "session=ready; Path=/"]], body: toByteSource("ok"), async dispose() {} };
    },
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "okok");
  assert.ok(result.stderr.includes("saved"), result.stderr);
  assert.deepEqual(cookies, [undefined, disabled ? undefined : "session=ready"]);
});

for (const keep of [false, true]) test(`wget loads literal VFS paths and saves session cookies=${keep}`, async () => {
  const sent: HttpHeaders[] = [];
  const result = await run(["--load-cookies=jar=input", "--save-cookies", "-", ...(keep ? ["--keep-session-cookies"] : []), "-O-", "https://example.test/data"], {
    transport: async request => {
      sent.push(request.headers);
      return { status: 200, statusText: "OK", headers: [["Set-Cookie", "session=fresh; Path=/"],
        ["Set-Cookie", "persistent=saved; Path=/; Expires=Wed, 01 Jan 2098 00:00:00 GMT"]], body: toByteSource("ok"), async dispose() {} };
    },
  }, { "/jar=input": "# Netscape HTTP Cookie File\nexample.test\tFALSE\t/\tTRUE\t0\tloaded\tvalue\n" });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "ok");
  assert.ok(result.stderr.includes("saved"), result.stderr);
  assert.ok(sent[0]!.some(([name, value]) => name === "Cookie" && value === "loaded=value"));
  const jar = new TextDecoder().decode(await readFuseFile(result.fs, "/-"));
  assert.ok(jar.includes("\tpersistent\tsaved\n"));
  assert.equal(jar.includes("\tsession\tfresh\n"), keep);
  assert.equal(jar.includes("\tloaded\tvalue\n"), keep);
});

for (const flags of [["--user=alice", "--password=secret"], ["--http-user", "alice", "--http-password", "secret"],
  ["--http-user=alice", "--http-password=secret", "--user=ignored", "--password=ignored"]]) {
  test(`wget accepts credentials: ${flags[0]}`, async () => {
    const sent: HttpHeaders[] = [];
    const result = await run([...flags, "-O-", "https://example.test/private"], { transport: async request => {
      sent.push(request.headers);
      const authenticated = request.headers.some(([name, value]) => name === "Authorization" && value === "Basic YWxpY2U6c2VjcmV0");
      return { status: authenticated ? 200 : 401, statusText: "", headers: [["WWW-Authenticate", 'Basic realm="private"']],
        body: toByteSource(authenticated ? "private data" : "unauthorized"), async dispose() {} };
    } });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "private data");
    assert.ok(result.stderr.includes("saved"), result.stderr);
    assert.equal(sent.length, 2);
    assert.ok(!sent[0]!.some(([name]) => name === "Authorization"));
  });
}

for (const args of [
  ["--auth-no-challenge", "--user=alice", "--password=secret", "https://example.test/private"],
  ["https://alice:secret@example.test/private"],
  ["--header=Authorization: Basic YWxpY2U6c2VjcmV0", "https://example.test/private"],
]) test(`preemptive authentication: ${args[0]!.split(":")[0]}`, async () => {
  let calls = 0;
  const result = await run(["-O-", ...args], { transport: async request => {
    calls++;
    assert.ok(request.headers.some(([name, value]) => name === "Authorization" && value === "Basic YWxpY2U6c2VjcmV0"));
    assert.equal(request.url, "https://example.test/private");
    return { status: 200, statusText: "OK", headers: [], body: toByteSource("private data"), async dispose() {} };
  } });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "private data");
  assert.equal(calls, 1);
});

test("wget reports authentication failure with status 6", async () => {
  let calls = 0;
  const result = await run(["--user=alice", "--password=wrong", "-O-", "https://example.test/private"], { transport: async () => {
    calls++;
    return { status: 401, statusText: "Unauthorized", headers: [["WWW-Authenticate", "Basic"]], body: toByteSource("unauthorized"), async dispose() {} };
  } });
  assert.equal(result.exitCode, 6, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(calls, 2);
});

test("wget scopes cookies on redirects and subsequent URL downloads", async () => {
  const cookies: (string | undefined)[] = [];
  const result = await run(["-O-", "https://example.test/account/login", "https://example.test/account/data", "http://example.test/account/data"], {
    transport: async request => {
      cookies.push(request.headers.find(([name]) => name === "Cookie")?.[1]);
      return { status: cookies.length === 1 ? 302 : 200, statusText: "", headers: cookies.length === 1
        ? [["Set-Cookie", "session=secret; Secure; Path=/account"], ["Location", "https://other.test/account/data"]] : [],
      body: toByteSource("ok"), async dispose() {} };
    },
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "okokok");
  assert.deepEqual(cookies, [undefined, undefined, "session=secret", undefined]);
});
