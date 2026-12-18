import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource, type CommandDefinition } from "safe-bash-contracts";
import { limitsFor } from "safe-bash-network-engine/shared";
import { parseArguments } from "./args.js";
import { createCurlCommand, createCurlCommands, curlCommands } from "./index.js";

async function run(command: CommandDefinition, args: string[], input = "", fs = createMemoryFuseFileSystem()) {
  const values = createCommandArguments(args);
  let stdout = "", stderr = "";
  const result = await command.execute({
    command: command.name, args: values.args, argumentValues: values, cwd: "/", env: {},
    fs, stdin: toByteSource(input),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    signal: new AbortController().signal,
  });
  return { ...result, stdout, stderr };
}

test("standalone curl works with only portable filesystem and command contracts", async () => {
  assert.equal(createCurlCommand().name, "curl");
  assert.ok(createCurlCommands().some(command => command.name === "curl"));
  assert.equal(curlCommands().name, "curl-commands");
  const result = await run(createCurlCommand(), ["--help"], "");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(result.stdout.length > 0);
});

test("curl config nesting is unlimited by default and honors an explicit depth", async () => {
  const fs = createMemoryFuseFileSystem();
  for (let depth = 0; depth < 20; depth++) {
    await writeFuseFile(fs, `/config${depth}`, new TextEncoder().encode(depth === 19 ? "url https://example.test/data" : `config /config${depth + 1}`));
  }
  for (const maxConfigDepth of [Infinity, 16]) {
    let calls = 0;
    const command = createCurlCommand({ authorize: () => true, limits: { maxConfigDepth }, transport: async () => {
      calls++;
      return { status: 200, statusText: "OK", headers: [], body: toByteSource(""), dispose: async () => {} };
    } });
    const result = await run(command, ["-K", "/config0"], "", fs);
    assert.equal(result.exitCode, maxConfigDepth === Infinity ? 0 : 2, result.stderr);
    assert.equal(calls, maxConfigDepth === Infinity ? 1 : 0);
  }
});

for (const line of [
  "silent https://other.test/", '--silent "https://other.test/"', "-s https://other.test/",
  'silent ""', "no-location https://other.test/",
  "user-agent", "--user-agent", "-sA", "config", "variable", "expand-user-agent",
  "--user-agent=agent https://other.test/", "-Aagent https://other.test/",
]) test(`curl rejects invalid config line ${JSON.stringify(line)} before any effects`, async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/config", new TextEncoder().encode(`${line}\nsilent\n`));
  const files = await readFuseDirectory(fs, "/");
  let authorizations = 0, requests = 0;
  const command = createCurlCommand({
    authorize: () => { authorizations++; return true; },
    transport: async () => {
      requests++;
      return { status: 200, statusText: "OK", headers: [], body: toByteSource("download"), async dispose() {} };
    },
  });
  const result = await run(command, ["-K", "/config", "-o", "/download", "https://example.test/a"], "", fs);
  assert.equal(result.exitCode, 2, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(authorizations, 0);
  assert.equal(requests, 0);
  assert.deepEqual(await readFuseDirectory(fs, "/"), files);
});

for (const config of [
  "silent\nurl https://example.test/a\n",
  'silent\nuser-agent ""\nurl https://example.test/a\n',
  "-sAagent\n--url=https://example.test/a\n",
  "--user-agent=agent\nurl https://example.test/a\n",
]) test(`curl accepts complete config lines ${JSON.stringify(config)}`, async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/config", new TextEncoder().encode(config));
  const files = await readFuseDirectory(fs, "/");
  const authorized: string[] = [], requested: string[] = [];
  const command = createCurlCommand({
    authorize: request => { authorized.push(request.url); return true; },
    transport: async request => {
      requested.push(request.url);
      return { status: 200, statusText: "OK", headers: [], body: toByteSource("ok"), async dispose() {} };
    },
  });
  const result = await run(command, ["-K", "/config"], "", fs);
  assert.deepEqual(result, { exitCode: 0, stdout: "ok", stderr: "" });
  assert.deepEqual(requested, ["https://example.test/a"]);
  assert.deepEqual(authorized, requested);
  assert.deepEqual(await readFuseDirectory(fs, "/"), files);
});

test("curl keeps a cumulative buffer limit across config files", async () => {
  const fs = createMemoryFuseFileSystem();
  const parent = new TextEncoder().encode("config /child\n");
  const child = new TextEncoder().encode("silent\nurl https://example.test/a\n");
  await writeFuseFile(fs, "/config", parent);
  await writeFuseFile(fs, "/child", child);
  const files = await readFuseDirectory(fs, "/");
  const total = parent.length + child.length;
  for (const maxBufferBytes of [total - 1, total]) {
    let authorizations = 0, requests = 0;
    const command = createCurlCommand({ limits: { maxBufferBytes },
      authorize: () => { authorizations++; return true; },
      transport: async () => {
        requests++;
        return { status: 200, statusText: "OK", headers: [], body: toByteSource(""), async dispose() {} };
      },
    });
    const result = await run(command, ["-K", "/config"], "", fs);
    assert.equal(result.exitCode === 0, maxBufferBytes === total, result.stderr);
    assert.equal(authorizations, maxBufferBytes === total ? 1 : 0);
    assert.equal(requests, authorizations);
    assert.deepEqual(await readFuseDirectory(fs, "/"), files);
  }
});

test("curl requires authorization before invoking an injected transport", async () => {
  let calls = 0;
  const command = createCurlCommand({ transport: async () => { calls++; throw new Error("unexpected transport"); } });
  const denied = await run(command, ["https://example.test/data"]);
  assert.notEqual(denied.exitCode, 0);
  assert.equal(calls, 0);
});

test("curl sends only the final user-agent and omits an explicitly empty agent", async () => {
  for (const agent of ["Agent2", ""]) {
    const headers: string[] = [];
    const command = createCurlCommand({ authorize: () => true, transport: async request => {
      headers.push(...request.headers.filter(([name]) => name.toLowerCase() === "user-agent").map(([, value]) => value));
      return { status: 200, statusText: "OK", headers: [], body: toByteSource(""), dispose: async () => {} };
    } });
    const result = await run(command, ["-A", "Agent1", "-A", agent, "https://example.test/data"]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(headers, agent ? [agent] : []);
  }
});

// curl 8.10.1 tool_parsecfg.c skips these at the first non-whitespace character.
for (const comment of ["# comment", "/ comment", "* comment", " \t# comment", " \t/ comment", " \t* comment"]) {
  test(`curl ignores config comment ${JSON.stringify(comment)}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/config", new TextEncoder().encode(`${comment}\n# neighboring comment\nuser-agent agent\n`));
    const authorized: string[] = [], requested: string[] = [];
    const command = createCurlCommand({
      authorize: request => { authorized.push(request.url); return true; },
      transport: async request => {
        requested.push(request.url);
        assert.deepEqual(request.headers.filter(([name]) => name.toLowerCase() === "user-agent"), [["User-Agent", "agent"]]);
        return { status: 200, statusText: "OK", headers: [], body: toByteSource("ok"), async dispose() {} };
      },
    });
    const result = await run(command, ["-K", "/config", "https://example.test/a"], "", fs);
    assert.deepEqual(result, { exitCode: 0, stdout: "ok", stderr: "" });
    assert.deepEqual(requested, ["https://example.test/a"]);
    assert.deepEqual(authorized, requested);
  });
}

// Recorded curl 8.10.1 config token boundaries (tool_parsecfg.c).
for (const [value, agent] of [
  ["agent # comment", "agent"],
  ['"agent" # comment', "agent"],
  ["agent\t# comment", "agent"],
  ['"agent with spaces" # comment', "agent with spaces"],
  [String.raw`"agent \"quoted\"" # comment`, 'agent "quoted"'],
  ["agent#literal", "agent#literal"],
  ['"agent/path"', "agent/path"],
  ['"/agent * literal"', "/agent * literal"],
  ['"agent # literal" # comment', "agent # literal"],
  ['"" # comment', ""],
  ['"agent"ignored suffix', "agent"],
] as const) test(`curl config user-agent token ${JSON.stringify(value)}`, async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/config", new TextEncoder().encode(`# full-line comment\n \t# indented comment\nuser-agent ${value}\n`));
  const requests: string[][] = [];
  const command = createCurlCommand({ authorize: () => true, transport: async request => {
    requests.push(request.headers.filter(([name]) => name.toLowerCase() === "user-agent").map(([, value]) => value));
    return { status: 200, statusText: "OK", headers: [], body: toByteSource(""), dispose: async () => {} };
  } });
  const result = await run(command, ["-K", "/config", "https://example.test/a"], "", fs);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(requests, [agent ? [agent] : []]);
});

// curl 8.10.1 unslashquote stops at a quote or physical line end and drops a final backslash.
for (const [value, agent] of [
  ['"agent', "agent"],
  ['"agent"', "agent"],
  ['"agent\\', "agent"],
  [String.raw`"agent\\"`, "agent\\"],
  ['"', ""],
] as const) {
  for (const ending of ["", "\n", '\nheader "X-Next: separate"\n']) {
    test(`curl ends config quote ${JSON.stringify(value)} at ${JSON.stringify(ending)}`, async t => {
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/config", new TextEncoder().encode(`user-agent ${value}${ending}`));
      const read = t.mock.method(fs, "read");
      const release = t.mock.method(fs, "release");
      const authorized: string[] = [], requested: string[] = [];
      const command = createCurlCommand({ limits: { maxConfigDepth: 1 },
        authorize: request => { authorized.push(request.url); return true; },
        transport: async request => {
          requested.push(request.url);
          assert.deepEqual(request.headers.filter(([name]) => name.toLowerCase() === "user-agent"),
            agent ? [["User-Agent", agent]] : []);
          assert.deepEqual(request.headers.filter(([name]) => name === "X-Next"),
            ending.includes("header") ? [["X-Next", "separate"]] : []);
          return { status: 200, statusText: "OK", headers: [], body: toByteSource("ok"), async dispose() {} };
        },
      });
      const result = await run(command, ["-K", "/config", "https://example.test/a"], "", fs);
      assert.deepEqual(result, { exitCode: 0, stdout: "ok", stderr: "" });
      assert.deepEqual(requested, ["https://example.test/a"]);
      assert.deepEqual(authorized, requested);
      assert.equal(new Set(read.mock.calls.map(call => call.arguments[0])).size, 1);
      assert.equal(release.mock.callCount(), 1);
    });
  }
}

test("curl counts ignored config comments toward the input buffer cap", async () => {
  const fs = createMemoryFuseFileSystem();
  const config = new TextEncoder().encode(`/ ${"x".repeat(64)}\n \t* ${"x".repeat(64)}\nuser-agent agent # comment\n`);
  await writeFuseFile(fs, "/config", config);
  for (const maxBufferBytes of [config.length - 1, config.length]) {
    let calls = 0;
    const command = createCurlCommand({ limits: { maxBufferBytes }, authorize: () => true, transport: async () => {
      calls++;
      return { status: 200, statusText: "OK", headers: [], body: toByteSource(""), dispose: async () => {} };
    } });
    const result = await run(command, ["-K", "/config", "https://example.test/a"], "", fs);
    assert.equal(result.exitCode === 0, maxBufferBytes === config.length, result.stderr);
    assert.equal(calls, maxBufferBytes === config.length ? 1 : 0);
  }
});

for (const exact of [false, true]) test(`curl selects ${exact ? "exact connection" : "response-header"} deadline capability`, async () => {
  let calls = 0;
  const transport = Object.assign(async (request: import("safe-bash-contracts/http").HttpRequest) => {
    calls++;
    assert.equal(request.connectTimeoutMs, exact ? 1000 : undefined);
    assert.equal(request.responseHeaderTimeoutMs, exact ? undefined : 1000);
    return { status: 200, statusText: "OK", headers: [], body: toByteSource("ok"), dispose: async () => {} };
  }, { supportsResponseHeaderTimeout: true as const, ...(exact ? { supportsConnectTimeout: true as const } : {}) });
  const result = await run(createCurlCommand({ authorize: () => true, transport }), ["--connect-timeout", "1", "https://example.test/"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "ok");
  assert.equal(calls, 1);
});

test("curl creates output parents and supplies cookie data", async () => {
 const fs = createMemoryFuseFileSystem();
 const command = createCurlCommand({ authorize: () => true, transport: async request => {
  assert.ok(request.headers.some(([name, value]) => name.toLowerCase() === "cookie" && value === "session=abc"));
  return { status: 200, statusText: "OK", headers: [], body: toByteSource("download"), dispose: async () => {} };
 } });
 const result = await run(command, ["--create-dirs", "--output-dir", "/nested", "-o", "file", "-b", "session=abc", "https://example.test/"], "", fs);
 assert.equal(result.exitCode, 0, result.stderr);
 assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/nested/file")), "download");
});

for (const delay of ["0.5", ".5", "1."]) test(`curl rejects fractional retry-delay ${delay} before authorization`, async () => {
  let authorizations = 0, requests = 0;
  const command = createCurlCommand({
    authorize: () => { authorizations++; return true; },
    transport: async () => {
      requests++;
      return { status: 200, statusText: "OK", headers: [], body: toByteSource("ok"), async dispose() {} };
    },
  });
  const result = await run(command, ["--retry-delay", delay, "https://example.test/a"]);
  assert.equal(result.exitCode, 2, result.stderr);
  assert.equal(authorizations, 0);
  assert.equal(requests, 0);
});

for (const delay of ["0", "1"]) test(`curl accepts integral retry-delay ${delay} without retrying`, async () => {
  let requests = 0;
  const command = createCurlCommand({ authorize: () => true, transport: async () => {
    requests++;
    return { status: 200, statusText: "OK", headers: [], body: toByteSource("ok"), async dispose() {} };
  } });
  const result = await run(command, ["--retry-delay", delay, "https://example.test/a"]);
  assert.deepEqual(result, { exitCode: 0, stdout: "ok", stderr: "" });
  assert.equal(requests, 1);
});

test("curl clamps integral retry delays to the host time limit", () => {
  for (const maxTimeMs of [50, 2000]) {
    const parsed = parseArguments(["--retry-delay", "1", "https://example.test/a"], limitsFor({ maxTimeMs }));
    assert.equal(parsed.retryDelayMs, Math.min(1000, maxTimeMs));
  }
});

for (const flag of ["--retry-all-errors", "--retry-connrefused"]) test(`curl ${flag} retries connection refusal`, async t => {
 t.mock.timers.enable({ apis: ["setTimeout"] });
 let calls = 0;
 const command = createCurlCommand({ authorize: () => true, transport: async () => {
  if (++calls === 1) throw Object.assign(new Error("refused"), { code: "ECONNREFUSED" });
  return { status: 200, statusText: "OK", headers: [], body: toByteSource("ok"), dispose: async () => {} };
 } });
 const pending = run(command, [flag, "--retry", "1", "--retry-delay", "1", "--retry-max-time", "2", "https://example.test/"]);
 await setImmediate();
 t.mock.timers.tick(1000);
 const result = await pending;
 assert.equal(result.exitCode, 0, result.stderr);
 assert.equal(calls, 2);
});

test("curl uses fetch with default unbounded limits", async t => {
 let calls = 0;
 t.mock.method(globalThis, "fetch", async () => { calls++; return new Response("portable"); });
 const result = await run(createCurlCommand({ authorize: () => true }), ["https://example.test/"]);
 assert.equal(result.exitCode, 0, result.stderr);
 assert.equal(result.stdout, "portable");
 assert.equal(calls, 1);
});

test("curl forwards insecure only to an explicitly capable transport", async () => {
 for (const flag of ["-k", "--insecure"]) {
  let calls = 0;
  const transport = Object.assign(async (request: import("safe-bash-contracts/http").HttpRequest) => {
   calls++; assert.equal(request.insecure, true);
   return { status: 200, statusText: "OK", headers: [], body: toByteSource(""), dispose: async () => {} };
  }, { supportsInsecureTls: true as const });
  assert.equal((await run(createCurlCommand({ authorize: () => true, transport }), [flag, "https://example.test/"])).exitCode, 0);
  assert.equal(calls, 1);
 }
 const rejected = await run(createCurlCommand({ authorize: () => true }), ["-k", "https://example.test/"]);
 assert.equal(rejected.exitCode, 2);
 assert.match(rejected.stderr, /cannot disable TLS/);
});

test("curl reads domain, path, secure and expiry scoped cookie files", async () => {
 const fs = createMemoryFuseFileSystem();
 await writeFuseFile(fs, "/cookies", new TextEncoder().encode([
  "# Netscape HTTP Cookie File", "example.test\tFALSE\t/\tTRUE\t0\tsession\tabc",
  "other.test\tFALSE\t/\tFALSE\t0\twrong\tx", "example.test\tFALSE\t/\tFALSE\t1\texpired\tx",
  "example.test\tFALSE\t/private\tFALSE\t0\tprivate\tx",
 ].join("\n")));
 const command = createCurlCommand({ authorize: () => true, transport: async request => {
  assert.deepEqual(request.headers.filter(([name]) => name === "Cookie"), [["Cookie", "session=abc"]]);
  return { status: 200, statusText: "OK", headers: [], body: toByteSource("ok"), dispose: async () => {} };
 } });
 const result = await run(command, ["--cookie", "/cookies", "https://example.test/"], "", fs);
 assert.equal(result.exitCode, 0, result.stderr);
});

test("retry-max-time prevents a retry whose delay exceeds the budget", async () => {
 let calls = 0;
 const command = createCurlCommand({ authorize: () => true, transport: async () => {
  calls++; throw Object.assign(new Error("refused"), { code: "ECONNREFUSED" });
 } });
 const result = await run(command, ["--retry-all-errors", "--retry", "5", "--retry-delay", "2", "--retry-max-time", "1", "https://example.test/"]);
 assert.notEqual(result.exitCode, 0);
 assert.equal(calls, 1);
});

test("literal cookies are removed across origins while each hop is authorized", async () => {
 const visits: string[] = [];
 const command = createCurlCommand({ authorize: request => { visits.push(request.url); return true; }, transport: async request => {
  const initial = new URL(request.url).hostname === "example.test";
  assert.equal(request.headers.some(([name]) => name === "Cookie"), initial);
  return { status: initial ? 302 : 200, statusText: "OK", headers: initial ? [["Location", "https://other.test/"]] : [], body: toByteSource(""), dispose: async () => {} };
 } });
 const result = await run(command, ["-L", "-b", "secret=abc", "https://example.test/"]);
 assert.equal(result.exitCode, 0, result.stderr);
 assert.deepEqual(visits, ["https://example.test/", "https://other.test/"]);
});

for (const failure of ["http", "body"]) test(`retry-all-errors recovers from ${failure} errors`, async t => {
 t.mock.timers.enable({ apis: ["setTimeout"] });
 let calls = 0;
 const command = createCurlCommand({ authorize: () => true, transport: async () => {
  const failed = ++calls === 1;
  return { status: failed && failure === "http" ? 404 : 200, statusText: "OK", headers: [],
   body: failed && failure === "body" ? (async function* () { yield new Uint8Array(); throw new Error("body interrupted"); })() : toByteSource("ok"), dispose: async () => {} };
 } });
 const pending = run(command, ["--retry-all-errors", "--retry", "1", "--retry-delay", "1", "--fail", "https://example.test/"]);
 await setImmediate();
 t.mock.timers.tick(1000);
 const result = await pending;
 assert.equal(result.exitCode, 0, result.stderr);
 assert.equal(calls, 2);
 assert.equal(result.stdout, "ok");
});

test("retry time exhaustion preserves the last response file", async () => {
 const fs = createMemoryFuseFileSystem();
 let calls = 0;
 const command = createCurlCommand({ authorize: () => true, transport: async () => {
  calls++;
  return { status: 503, statusText: "Unavailable", headers: [], body: toByteSource("unavailable"), dispose: async () => {} };
 } });
 const result = await run(command, ["--retry", "1", "--retry-delay", "2", "--retry-max-time", "1", "-o", "/response", "https://example.test/"], "", fs);
 assert.equal(result.exitCode, 0, result.stderr);
 assert.equal(calls, 1);
 assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/response")), "unavailable");
});

for (const denyRedirect of [false, true]) test(`stdin replay preserves redirect authorization and cleanup (deny=${denyRedirect})`, async () => {
 const fs = createMemoryFuseFileSystem();
 const authorized: string[] = [];
 const uploads: string[] = [];
 const payload = "bytes\u0000\r\n".repeat(4096);
 const command = createCurlCommand({ limits: { maxBufferBytes: 1024 },
  authorize(request) { authorized.push(request.url); return !denyRedirect || authorized.length === 1; },
  transport: async request => {
   let uploaded = "";
   for await (const bytes of request.body!) uploaded += new TextDecoder().decode(bytes);
   uploads.push(uploaded);
   return { status: uploads.length === 1 ? 307 : 200, statusText: "", headers: uploads.length === 1 ? [["Location", "https://redirect.test/next"]] : [], body: toByteSource(""), async dispose() {} };
  },
 });
 const result = await run(command, ["-L", "-T", "-", "https://example.test/start"], payload, fs);
 assert.equal(result.exitCode, denyRedirect ? 7 : 0, result.stderr);
 assert.deepEqual(authorized, ["https://example.test/start", "https://redirect.test/next"]);
 assert.deepEqual(uploads, denyRedirect ? [payload] : [payload, payload]);
 assert.deepEqual(await readFuseDirectory(fs, "/"), []);
});

test("changed replay storage reports curl failure without replacing it with cleanup errors", async () => {
 const fs = createMemoryFuseFileSystem();
 const createAnonymous = fs.createAnonymous!;
 let retained: Awaited<ReturnType<typeof createAnonymous>> | undefined;
 fs.createAnonymous = async (...args) => retained = await createAnonymous(...args);
 let calls = 0;
 const command = createCurlCommand({ authorize: () => true, transport: async request => {
  calls++;
  for await (const bytes of request.body!) void bytes;
  await fs.write!(retained!.ino, retained!.fh, 0n, new TextEncoder().encode("other"));
  return { status: 307, statusText: "", headers: [["Location", "https://example.test/next"]], body: toByteSource(""), async dispose() {} };
 } });
 const result = await run(command, ["-L", "-T", "-", "https://example.test/start"], "first", fs);
 assert.equal(result.exitCode, 65, result.stderr);
 assert.match(result.stderr, /Failed reading stdin replay storage/);
 assert.equal(calls, 2);
 assert.deepEqual(await readFuseDirectory(fs, "/"), []);
 await assert.rejects(fs.getattr(retained!.ino, retained!.fh), { code: "EBADF" });
});

test("cookie engine learns redirects, replaces cookies across URLs and saves a reusable jar", async () => {
 const fs = createMemoryFuseFileSystem();
 const seen: string[] = [];
 const command = createCurlCommand({ authorize: () => true, transport: async request => {
  seen.push(request.headers.find(([name]) => name === "Cookie")?.[1] ?? "");
  const login = request.url.endsWith("/login");
  return { status: login ? 302 : 200, statusText: "OK",
   headers: login ? [["Location", "/home"], ["Set-Cookie", "session=first; Path=/; HttpOnly"]] : [["Set-Cookie", "session=second; Path=/"]],
   body: toByteSource(login ? "" : "ok"), dispose: async () => {} };
 } });
 const result = await run(command, ["-L", "-b", "", "https://example.test/login", "https://example.test/home"], "", fs);
 assert.equal(result.exitCode, 0, result.stderr);
 assert.equal(result.stdout, "okok");
 assert.deepEqual(seen, ["", "session=first", "session=second"]);
 seen.length = 0;
 const saved = await run(command, ["--cookie-jar", "/jar", "https://example.test/home"], "", fs);
 assert.equal(saved.exitCode, 0, saved.stderr);
 assert.ok(new TextDecoder().decode(await readFuseFile(fs, "/jar")).includes("example.test\tFALSE\t/\tFALSE\t0\tsession\tsecond"));
 const loaded = await run(command, ["-b", "/jar", "https://example.test/home"], "", fs);
 assert.equal(loaded.exitCode, 0, loaded.stderr);
 assert.deepEqual(seen, ["", "session=second"]);
});

test("learned cookies respect path, host and secure scope and do not survive executions", async () => {
 const seen: string[] = [];
 const command = createCurlCommand({ authorize: () => true, transport: async request => {
  seen.push(request.headers.find(([name]) => name === "Cookie")?.[1] ?? "");
  return { status: 200, statusText: "OK", headers: request.url.endsWith("/login") ? [
   ["Set-Cookie", "host=only; Path=/"], ["Set-Cookie", "secure=yes; Secure; Path=/"],
   ["Set-Cookie", "private=yes; Path=/private"], ["Set-Cookie", "shared=yes; Domain=example.test; Path=/"],
  ] : [], body: toByteSource("ok"), dispose: async () => {} };
 } });
 const result = await run(command, ["-b", "", "https://example.test/login", "http://example.test/", "https://sub.example.test/", "https://other.test/"]);
 assert.equal(result.exitCode, 0, result.stderr);
 assert.deepEqual(seen, ["", "host=only; shared=yes", "shared=yes", ""]);
 seen.length = 0;
 assert.equal((await run(command, ["https://example.test/"])).exitCode, 0);
 assert.deepEqual(seen, [""]);
});

test("cookie jar can use stdout and records cookies from a failed HTTP response", async () => {
 const command = createCurlCommand({ authorize: () => true, transport: async () => ({ status: 401, statusText: "Unauthorized",
  headers: [["Set-Cookie", "session=failed; HttpOnly; Path=/"]], body: toByteSource("no"), dispose: async () => {} }) });
 const result = await run(command, ["-f", "-c", "-", "https://example.test/"]);
 assert.equal(result.exitCode, 22);
 assert.equal(result.stdout, "# Netscape HTTP Cookie File\n#HttpOnly_example.test\tFALSE\t/\tFALSE\t0\tsession\tfailed\n");
});


test("curl infers HTTP before authorization and saves a redirected response", async () => {
  const fs = createMemoryFuseFileSystem();
  const authorized: string[] = [];
  const requested: string[] = [];
  const command = createCurlCommand({
    authorize: request => { authorized.push(request.url); return true; },
    transport: async request => {
      requested.push(request.url);
      return request.url === "http://example.test/start"
        ? { status: 302, statusText: "Found", headers: [["Location", "https://example.test/final"]], body: toByteSource(""), dispose: async () => {} }
        : { status: 200, statusText: "OK", headers: [], body: toByteSource("download"), dispose: async () => {} };
    },
  });
  const result = await run(command, ["-L", "-o", "/download", "-w", "%{url_effective}", "example.test/start"], "", fs);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "https://example.test/final");
  assert.deepEqual(requested, ["http://example.test/start", "https://example.test/final"]);
  assert.deepEqual(authorized, requested);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/download")), "download");
});

// curl --max-redirs documents -1 as unlimited; host policy still caps hops.
for (const [option, cap, code, visits] of [
  ["-1", Infinity, 0, 4], ["-1", 1, 47, 2], ["2", Infinity, 47, 3],
  ["0", Infinity, 47, 1], ["-2", Infinity, 2, 0],
] as const) test(`max-redirs ${option} respects host cap ${cap}`, async () => {
  const requested: string[] = [], authorized: string[] = [];
  let disposed = 0;
  const command = createCurlCommand({
    limits: { maxRedirects: cap },
    authorize: request => { authorized.push(request.url); return true; },
    transport: async request => {
      requested.push(request.url);
      const hop = Number(new URL(request.url).pathname.slice(1));
      return { status: hop < 3 ? 302 : 200, statusText: "",
        headers: hop < 3 ? [["Location", `/${hop + 1}`]] : [],
        body: toByteSource(hop < 3 ? "" : "ok"), async dispose() { disposed++; } };
    },
  });
  const result = await run(command, ["-L", "--max-redirs", option, "https://example.test/0"]);
  assert.equal(result.exitCode, code, result.stderr);
  assert.equal(result.stdout, code === 0 ? "ok" : "");
  if (code === 0) assert.equal(result.stderr, "");
  else assert.ok(result.stderr.includes(`(${code})`), result.stderr);
  assert.equal(requested.length, visits);
  assert.deepEqual(authorized, requested);
  assert.equal(disposed, visits);
});


test("curl max-time resets across retries through the published network engine", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let now = 0, calls = 0;
  t.mock.method(performance, "now", () => now);
  const command = createCurlCommand({ authorize: () => true, transport: async () => {
    const first = ++calls === 1;
    await new Promise(resolve => setTimeout(resolve, 60));
    return { status: first ? 503 : 200, statusText: "", headers: [],
      body: toByteSource(first ? "" : "ok"), async dispose() {} };
  } });
  let settled = false;
  const pending = run(command, ["--max-time", "0.1", "--retry", "1", "--retry-delay", "1", "https://example.test/"])
    .finally(() => { settled = true; });
  for (let turn = 0; turn < 200 && !settled; turn++) {
    await setImmediate();
    now += 10;
    t.mock.timers.tick(10);
  }
  assert.equal(settled, true);
  assert.deepEqual(await pending, { exitCode: 0, stdout: "ok", stderr: "" });
  assert.equal(calls, 2);
});

for (const knownLength of [true, false]) for (const [option, cap, code] of [
  ["0", undefined, 0], ["0", 2, 0], ["0", 1, 63],
  ["1", undefined, 63], ["2", undefined, 0], ["2", 1, 63],
] as const) test(`max-filesize ${option} respects host cap ${cap} with ${knownLength ? "known" : "streamed"} length`, async () => {
  let disposed = 0, reads = 0, completed = false, closed = false;
  const command = createCurlCommand({
    limits: cap === undefined ? {} : { maxDownloadBytes: cap },
    authorize: () => true,
    transport: async () => ({
      status: 200, statusText: "OK", headers: knownLength ? [["Content-Length", "2"]] : [],
      body: (async function* () {
        try {
          for (const chunk of ["o", "k"]) {
            reads++;
            yield new TextEncoder().encode(chunk);
          }
          completed = true;
        } finally { closed = true; }
      })(),
      async dispose() { disposed++; },
    }),
  });
  const result = await run(command, ["--max-filesize", option, "https://example.test/a"]);
  assert.equal(result.exitCode, code, result.stderr);
  assert.equal(result.stdout, code === 0 ? "ok" : knownLength ? "" : "o");
  if (code === 0) assert.equal(result.stderr, "");
  else assert.ok(result.stderr.includes("(63) Response exceeds download byte limit"), result.stderr);
  assert.equal(disposed, 1);
  assert.equal(reads, code !== 0 && knownLength ? 0 : 2);
  assert.equal(completed, code === 0);
  assert.equal(closed, reads > 0);
});
