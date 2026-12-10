import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import dns from "node:dns/promises";
import { EventEmitter } from "node:events";
import http, { type RequestOptions } from "node:http";
import https from "node:https";
import { syncBuiltinESMExports } from "node:module";
import { test, type TestContext } from "node:test";
import { createNodeHttpTransport, type NodeHttpTransportOptions } from "../../../src/commands/network/transport.js";
import type { HttpRequest } from "../../../src/commands/network/types.js";
import { Shell } from "../../../src/shell/shell.js";
import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { createOriginAuthorizer } from "../../../src/commands/network/authorizer.js";
import { networkCommands } from "../../../src/commands/network/index.js";
import { run } from "./helpers.js";

type Address = { address: string; family: 4 | 6 };
type SocketRequestOptions = RequestOptions & { autoSelectFamily?: boolean };
type ProtectedRequest = HttpRequest & { denyPrivateNetworks?: true };
type ResolverOptions = NodeHttpTransportOptions & {
  resolveAddress?: (hostname: string, signal: AbortSignal) => Promise<Address>;
};

function deferred<Value>() {
  let resolve!: (value: Value) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<Value>((done, failed) => { resolve = done; reject = failed; });
  return { promise, resolve, reject };
}

function request(overrides: Partial<ProtectedRequest> = {}): ProtectedRequest {
  return { url: "http://public.example:8080/path?query=1", method: "GET", headers: [],
    signal: new AbortController().signal, denyPrivateNetworks: true, ...overrides };
}

function mockRequests(context: TestContext, redirect?: string) {
  const calls: { url: URL; options: SocketRequestOptions; writes: Uint8Array[]; destroys: number }[] = [];
  const implementation = (url: URL, options: SocketRequestOptions, receive: (response: unknown) => void) => {
    const call = { url, options, writes: [] as Uint8Array[], destroys: 0 };
    calls.push(call);
    const location = calls.length === 1 ? redirect : undefined;
    const outgoing = new EventEmitter() as EventEmitter & {
      write: (chunk: Uint8Array, done: () => void) => void;
      end: () => void;
      destroy: (error?: Error) => void;
    };
    outgoing.write = (chunk, done) => { call.writes.push(new Uint8Array(chunk)); done(); };
    outgoing.end = () => queueMicrotask(() => receive({ rawHeaders: location === undefined ? [] : ["Location", location],
      statusCode: location === undefined ? 200 : 302,
      statusMessage: "OK", httpVersion: "1.1", destroy() {},
      async *[Symbol.asyncIterator]() { yield new Uint8Array([1]); } }));
    outgoing.destroy = error => {
      call.destroys++;
      queueMicrotask(() => { if (error) outgoing.emit("error", error); outgoing.emit("close"); });
    };
    return outgoing;
  };
  context.mock.method(http, "request", implementation);
  context.mock.method(https, "request", implementation);
  syncBuiltinESMExports();
  context.after(() => { context.mock.restoreAll(); syncBuiltinESMExports(); });
  return calls;
}

function pinnedLookup(options: RequestOptions, all = false): Promise<unknown[]> {
  return new Promise((resolve, reject) => {
    const lookup = options.lookup as unknown as (
      hostname: string, options: { all: boolean }, callback: (error: Error | null, ...values: unknown[]) => void
    ) => void;
    lookup("public.example", { all }, (error, ...values) => error ? reject(error) : resolve(values));
  });
}

test("Node transport advertises address enforcement", () => {
  assert.equal((createNodeHttpTransport() as { supportsPrivateNetworkDeny?: true }).supportsPrivateNetworkDeny, true);
  assert.equal(createNodeHttpTransport().supportsConnectTimeout, true);
});

test("connection timeout is host-capped for each redirect and disabled by a later zero", async () => {
  const deadlines: (number | undefined)[] = [];
  const transport = Object.assign(async (input: HttpRequest) => {
    deadlines.push(input.connectTimeoutMs);
    return { status: input.url.endsWith("/next") ? 200 : 302, statusText: "OK",
      headers: [["Location", "/next"]] as const,
      body: (async function* () {})(), async dispose() {} };
  }, { supportsConnectTimeout: true as const });
  const result = await run(["-L", "--connect-timeout", "999999999", "http://127.0.0.1/"], {
    options: { transport, limits: { maxTimeMs: 1000 } },
  });
  assert.equal(result.exitCode, 0, result.stderr.toString());
  assert.deepEqual(deadlines, [1000, 1000]);
  const disabled = await run(["--connect-timeout", "1", "--connect-timeout", "0", "http://127.0.0.1/next"], {
    options: { transport },
  });
  assert.equal(disabled.exitCode, 0, disabled.stderr.toString());
  assert.equal(deadlines.at(-1), undefined);
});

test("connection deadline cancels protected DNS and returns curl 28", async () => {
  let signal: AbortSignal | undefined;
  const transport = createNodeHttpTransport({ resolveAddress: async (_hostname, borrowed) => {
    signal = borrowed;
    return new Promise(() => {});
  } });
  const result = await run(["--connect-timeout", "0.01", "http://public.example/"], { options: {
    transport, authorize: request => { request.requirePrivateNetworkDeny?.(); return true; },
  } });
  assert.equal(result.exitCode, 28, result.stderr.toString());
  assert.match(result.stderr.toString(), /Connection timed out/);
  assert.equal(signal?.aborted, true);
});

for (const protocol of ["http:", "https:"]) {
  test(`${protocol} connection deadline waits for the correct socket readiness event`, async context => {
    const outgoing = new EventEmitter();
    const socket = new EventEmitter();
    let destroyed = 0;
    const implementation = () => Object.assign(outgoing, {
      write(_chunk: unknown, done: () => void) { done(); },
      end() { outgoing.emit("socket", socket); if (protocol === "https:") socket.emit("connect"); },
      destroy() { destroyed++; queueMicrotask(() => outgoing.emit("close")); },
    });
    context.mock.method(http, "request", implementation);
    context.mock.method(https, "request", implementation);
    syncBuiltinESMExports();
    context.after(() => { context.mock.restoreAll(); syncBuiltinESMExports(); });
    await assert.rejects(createNodeHttpTransport()({
      url: `${protocol}//public.example/`, method: "GET", headers: [],
      signal: new AbortController().signal, connectTimeoutMs: 10,
    }), { exitCode: 28 });
    assert.equal(destroyed, 1);
  });
}

test("protected DNS is resolved once, snapshotted and pinned without changing URL or Host", async context => {
  const calls = mockRequests(context);
  const candidate: Address = { address: "93.184.216.34", family: 4 };
  const resolutions: string[] = [];
  const options: ResolverOptions = { resolveAddress: async hostname => { resolutions.push(hostname); return candidate; } };
  const response = await createNodeHttpTransport(options)(request({ headers: [["Host", "other.example"]] }));
  candidate.address = "127.0.0.1";
  candidate.family = 6;
  assert.deepEqual(resolutions, ["public.example"]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.url.href, "http://public.example:8080/path?query=1");
  assert.deepEqual(calls[0]!.options.headers, { host: "other.example" });
  assert.equal(calls[0]!.options.agent, false);
  assert.equal(calls[0]!.options.family, 4);
  assert.equal(calls[0]!.options.autoSelectFamily, false);
  assert.deepEqual(await pinnedLookup(calls[0]!.options), ["93.184.216.34", 4]);
  assert.deepEqual(await pinnedLookup(calls[0]!.options, true), [[{ address: "93.184.216.34", family: 4 }]]);
  await response.dispose();
});

test("default resolver requests one DNS candidate and pins it", async context => {
  const calls = mockRequests(context);
  const lookups: unknown[][] = [];
  context.mock.method(dns, "lookup", async (...args: unknown[]) => {
    lookups.push(args);
    return { address: "93.184.216.34", family: 4 };
  });
  syncBuiltinESMExports();
  const response = await createNodeHttpTransport()(request());
  assert.deepEqual(lookups, [["public.example", { all: false }]]);
  assert.deepEqual(await pinnedLookup(calls[0]!.options), ["93.184.216.34", 4]);
  await response.dispose();
});

for (const candidate of [
  { address: "127.0.0.1", family: 4 }, { address: "10.1.2.3", family: 4 },
  { address: "::1", family: 6 }, { address: "fc00::1", family: 6 },
  { address: "::ffff:127.0.0.1", family: 6 }, { address: "64:ff9b::192.168.0.1", family: 6 },
  { address: "100.100.100.200", family: 4 }, { address: "198.18.0.1", family: 4 },
  { address: "224.0.0.1", family: 4 }, { address: "240.0.0.1", family: 4 },
  { address: "255.255.255.255", family: 4 }, { address: "64:ff9b:1::8.8.8.8", family: 6 },
  { address: "fec0::1", family: 6 }, { address: "ff02::1", family: 6 },
  { address: "::127.0.0.1", family: 6 }, { address: "2002:a9fe:a9fe::808:808", family: 6 },
  { address: "::ffff:100.100.100.200", family: 6 }, { address: "::ffff:0:100.100.100.200", family: 6 },
  { address: "64:ff9b::100.100.100.200", family: 6 },
  { address: "public.example", family: 4 }, { address: "127.1", family: 4 },
  { address: "93.184.216.34", family: 6 }, { address: "2606:4700::1111", family: 4 },
  { address: "93.184.216.34", family: 0 }, { address: "[2606:4700::1111]", family: 6 },
]) {
  test(`rejects candidate ${candidate.address}/${candidate.family} before request or upload`, async context => {
    const calls = mockRequests(context);
    let uploads = 0;
    const options: ResolverOptions = { resolveAddress: async () => candidate as Address };
    await assert.rejects(createNodeHttpTransport(options)(request({ body: {
      async *[Symbol.asyncIterator]() { uploads++; yield new Uint8Array([1]); },
    } })), error => error instanceof Error);
    assert.equal(calls.length, 0);
    assert.equal(uploads, 0);
  });
}

for (const hostname of ["127.1", "[::1]", "[::ffff:127.0.0.1]", "localhost", "LOCALHOST.",
  "100.100.100.200", "198.18.0.1", "224.0.0.1", "240.0.0.1", "255.255.255.255",
  "[64:ff9b:1::808:808]", "[fec0::1]", "[ff02::1]", "[::127.0.0.1]", "[2002:a9fe:a9fe::1]",
]) {
  test(`private literal/name ${hostname} never resolves or constructs`, async context => {
    const calls = mockRequests(context);
    let resolutions = 0;
    const options: ResolverOptions = { resolveAddress: async () => { resolutions++; return { address: "93.184.216.34", family: 4 }; } };
    await assert.rejects(createNodeHttpTransport(options)(request({ url: `http://${hostname}/` })));
    assert.equal(resolutions, 0);
    assert.equal(calls.length, 0);
  });
}

for (const [hostname, address, family] of [
  ["93.184.216.34", "93.184.216.34", 4], ["[2606:4700::1111]", "2606:4700::1111", 6],
  ["[::8.8.8.8]", "::808:808", 6], ["[::ffff:8.8.8.8]", "::ffff:808:808", 6],
  ["[::ffff:0:8.8.8.8]", "::ffff:0:808:808", 6], ["[64:ff9b::8.8.8.8]", "64:ff9b::808:808", 6],
  ["[2002:808:808::7f00:1]", "2002:808:808::7f00:1", 6],
] as const) {
  test(`public literal ${hostname} bypasses DNS and keeps its numeric family`, async context => {
    const calls = mockRequests(context);
    const options: ResolverOptions = { resolveAddress: async () => { assert.fail("literal must not resolve"); } };
    const response = await createNodeHttpTransport(options)(request({ url: `http://${hostname}:8080/` }));
    assert.equal(calls[0]!.options.family, family);
    assert.deepEqual(await pinnedLookup(calls[0]!.options), [address, family]);
    await response.dispose();
  });
}

test("unflagged and runtime-false requests preserve legacy DNS admission", async context => {
  const calls = mockRequests(context);
  const options: ResolverOptions = { resolveAddress: async () => { assert.fail("legacy request must not resolve here"); } };
  const destinations = ["127.0.0.1", "100.100.100.200", "198.18.0.1", "224.0.0.1", "240.0.0.1",
    "255.255.255.255", "[64:ff9b:1::808:808]", "[fec0::1]", "[ff02::1]", "[::127.0.0.1]", "[2002:a9fe:a9fe::1]"];
  for (const hostname of destinations) for (const flag of [undefined, false]) {
    const input = request({ url: `http://${hostname}/` });
    const response = await createNodeHttpTransport(options)({ ...input, denyPrivateNetworks: flag } as HttpRequest);
    await response.dispose();
  }
  assert.equal(calls.length, destinations.length * 2);
  for (const call of calls) {
    assert.equal(call.options.lookup, undefined);
    assert.equal(call.options.autoSelectFamily, undefined);
  }
});

for (const candidate of [
  { address: "100.100.100.200", family: 4 }, { address: "198.18.0.1", family: 4 },
  { address: "224.0.0.1", family: 4 }, { address: "240.0.0.1", family: 4 },
  { address: "255.255.255.255", family: 4 }, { address: "64:ff9b:1::808:808", family: 6 },
  { address: "fec0::1", family: 6 }, { address: "ff02::1", family: 6 },
  { address: "::127.0.0.1", family: 6 }, { address: "2002:a9fe:a9fe::808:808", family: 6 },
] as const) {
  for (const redirect of [false, true]) {
    test(`Shell denies resolved ${candidate.address} before ${redirect ? "redirect" : "initial"} Node dispatch`, async context => {
      const target = "http://target.example/secret";
      const calls = mockRequests(context, redirect ? target : undefined);
      const resolutions: string[] = [];
      const transport = createNodeHttpTransport({ resolveAddress: async hostname => {
        resolutions.push(hostname);
        return hostname === "public.example" ? { address: "8.8.8.8", family: 4 } : candidate;
      } });
      const shell = new Shell({ fs: (createMemoryFuseFileSystem()) }).use(networkCommands({ transport,
        authorize: createOriginAuthorizer("*", { denyPrivateNetworks: true }),
      }));
      try {
        const result = await shell.exec(`curl -L '${redirect ? "http://public.example/start" : target}'`);
        assert.equal(result.exitCode, 7, result.stderr);
        assert.equal(result.stdout, "");
        assert.deepEqual(resolutions, redirect ? ["public.example", "target.example"] : ["target.example"]);
        assert.deepEqual(calls.map(call => call.url.href), redirect ? ["http://public.example/start"] : []);
      } finally { await shell.dispose(); }
      assert.ok(calls.every(call => call.destroys === 1));
    });
  }
}

for (const reason of [null, false, 0, "", new Error("canceled")]) {
  test(`pre-abort preserves ${String(reason)} with zero acquisition`, async context => {
    const calls = mockRequests(context);
    const controller = new AbortController();
    controller.abort(reason);
    const options: ResolverOptions = { resolveAddress: async () => { assert.fail("pre-aborted DNS"); } };
    await assert.rejects(createNodeHttpTransport(options)(request({ signal: controller.signal })), error => error === reason);
    assert.equal(calls.length, 0);
  });
}

test("immediate registered disposal closes admission before resolver", async context => {
  const calls = mockRequests(context);
  let cleanup: Promise<void> | undefined;
  let resolutions = 0;
  const options: ResolverOptions = { resolveAddress: async () => { resolutions++; return { address: "93.184.216.34", family: 4 }; } };
  await assert.rejects(createNodeHttpTransport(options)(request({ registerCleanup: dispose => { cleanup = Promise.resolve(dispose()); } })));
  await cleanup;
  assert.equal(resolutions, 0);
  assert.equal(calls.length, 0);
});

test("abort between scheduling and resolver admission performs no DNS", async context => {
  const calls = mockRequests(context);
  const controller = new AbortController();
  const reason = false;
  let resolutions = 0;
  const options: ResolverOptions = { resolveAddress: async () => { resolutions++; return { address: "93.184.216.34", family: 4 }; } };
  await assert.rejects(createNodeHttpTransport(options)(request({ signal: controller.signal,
    registerCleanup: () => { queueMicrotask(() => controller.abort(reason)); },
  })), error => error === reason);
  assert.equal(resolutions, 0);
  assert.equal(calls.length, 0);
});

for (const completion of ["resolve", "reject"] as const) {
  test(`cancellation settles without waiting for opaque DNS and observes late ${completion}`, async context => {
    const calls = mockRequests(context);
    const controller = new AbortController();
    const entered = deferred<void>();
    const candidate = deferred<Address>();
    let cleanup: (() => Promise<void>) | undefined;
    let uploads = 0;
    const options: ResolverOptions = { resolveAddress: async (_hostname, signal) => {
      assert.ok(cleanup);
      assert.equal(signal.aborted, false);
      entered.resolve();
      return candidate.promise;
    } };
    const pending = createNodeHttpTransport(options)(request({ signal: controller.signal,
      registerCleanup: dispose => { cleanup = () => Promise.resolve(dispose()); },
      body: { async *[Symbol.asyncIterator]() { uploads++; yield new Uint8Array([1]); } },
    }));
    await Promise.race([entered.promise, pending.then(() => { assert.fail("DNS admission was bypassed"); })]);
    const rejected = assert.rejects(pending, error => error === null);
    controller.abort(null);
    await rejected;
    await cleanup!();
    if (completion === "resolve") candidate.resolve({ address: "93.184.216.34", family: 4 });
    else candidate.reject(false);
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(calls.length, 0);
    assert.equal(uploads, 0);
  });
}

test("resolver completion cannot acquire after abort", async context => {
  const calls = mockRequests(context);
  const controller = new AbortController();
  const options: ResolverOptions = { resolveAddress: async () => {
    controller.abort(0);
    return { address: "93.184.216.34", family: 4 };
  } };
  await assert.rejects(createNodeHttpTransport(options)(request({ signal: controller.signal })), error => error === 0);
  assert.equal(calls.length, 0);
});

test("each concurrent request retains its own pinned candidate", async context => {
  const calls = mockRequests(context);
  const first = deferred<Address>();
  const second = deferred<Address>();
  const transport = createNodeHttpTransport({ resolveAddress: hostname => hostname === "first.example" ? first.promise : second.promise });
  const pendingFirst = transport(request({ url: "http://first.example/" }));
  const pendingSecond = transport(request({ url: "http://second.example/" }));
  second.resolve({ address: "2606:4700::1111", family: 6 });
  const responseSecond = await pendingSecond;
  first.resolve({ address: "93.184.216.34", family: 4 });
  const responseFirst = await pendingFirst;
  assert.deepEqual(await pinnedLookup(calls[0]!.options), ["2606:4700::1111", 6]);
  assert.deepEqual(await pinnedLookup(calls[1]!.options), ["93.184.216.34", 4]);
  await Promise.all([responseFirst.dispose(), responseSecond.dispose()]);
});

test("candidate getters are snapshotted once and cancellation still prevents request admission", async context => {
  const calls = mockRequests(context);
  const controller = new AbortController();
  let reads = 0;
  const transport = createNodeHttpTransport({ resolveAddress: async () => ({
    get address() { reads++; controller.abort(false); return "93.184.216.34"; }, family: 4,
  }) });
  await assert.rejects(transport(request({ signal: controller.signal })), error => error === false);
  assert.equal(reads, 1);
  assert.equal(calls.length, 0);
});

for (const reason of [null, false, 0, ""]) {
  test(`resolver failure preserves ${String(reason)} and closes cooperative cleanup`, async context => {
    const calls = mockRequests(context);
    let cleanup: (() => Promise<void>) | undefined;
    const transport = createNodeHttpTransport({ resolveAddress: async () => { throw reason; } });
    await assert.rejects(transport(request({ registerCleanup: dispose => { cleanup = () => Promise.resolve(dispose()); } })), error => error === reason);
    await cleanup!();
    assert.equal(calls.length, 0);
  });
}

test("cleanup during unresolved DNS settles admission and ignores late successful acquisition", async context => {
  const calls = mockRequests(context);
  const entered = deferred<void>();
  const candidate = deferred<Address>();
  let cleanup!: () => Promise<void>;
  const transport = createNodeHttpTransport({ resolveAddress: async () => { entered.resolve(); return candidate.promise; } });
  const pending = transport(request({ registerCleanup: dispose => { cleanup = () => Promise.resolve(dispose()); } }));
  await entered.promise;
  const rejected = assert.rejects(pending, error => error instanceof DOMException && error.name === "AbortError");
  await Promise.all([cleanup(), cleanup()]);
  await rejected;
  candidate.resolve({ address: "93.184.216.34", family: 4 });
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(calls.length, 0);
});

test("Shell existing private-network option reaches actual Node transport and denies resolved private upload", async context => {
  const calls = mockRequests(context);
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/payload", new Uint8Array([1, 2, 3]));
  const resolutions: string[] = [];
  const transport = createNodeHttpTransport({ resolveAddress: async hostname => {
    resolutions.push(hostname);
    return { address: "127.0.0.1", family: 4 };
  } });
  const shell = new Shell({ fs: fs }).use(networkCommands({ transport,
    authorize: createOriginAuthorizer("*", { denyPrivateNetworks: true }),
  }));
  try {
    const result = await shell.exec("curl --data-binary @/payload http://public.example/");
    assert.equal(result.exitCode, 7);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /Private network destination denied/u);
    assert.deepEqual(resolutions, ["public.example"]);
    assert.equal(calls.length, 0);
  } finally { await shell.dispose(); }
});

test("Shell existing private-network option reaches actual Node transport and pins public upload", async context => {
  const calls = mockRequests(context);
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/payload", new Uint8Array([1, 2, 3]));
  const transport = createNodeHttpTransport({ resolveAddress: async () => ({ address: "93.184.216.34", family: 4 }) });
  const shell = new Shell({ fs: fs }).use(networkCommands({ transport,
    authorize: createOriginAuthorizer("*", { denyPrivateNetworks: true }),
  }));
  try {
    const result = await shell.exec("curl --data-binary @/payload http://public.example/");
    assert.equal(result.exitCode, 0);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0]!.writes, [new Uint8Array([1, 2, 3])]);
    assert.deepEqual(await pinnedLookup(calls[0]!.options), ["93.184.216.34", 4]);
  } finally { await shell.dispose(); }
});
