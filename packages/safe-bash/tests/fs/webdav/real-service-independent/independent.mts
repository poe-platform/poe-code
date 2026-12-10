import { compareFuseInodes, registerFuseIdentity, resolveFusePath } from "@poe-platform/safe-fs/core";
import { createNodeFsBridge } from "@poe-platform/safe-fs/node";
import { mkdirFusePath, readFuseFile, readFuseFileStream, setattrFusePath, statFusePath, writeFuseFile } from "@poe-platform/safe-bash";
import assert from "node:assert/strict";
import { readFile, writeFile, stat as hostStat } from "node:fs/promises";
import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { FsError, createWebDavFuseFileSystem as RootWebDav, collectBytes } from "@poe-platform/safe-bash";
import { createWebDavFuseFileSystem } from "@poe-platform/safe-bash/fs/webdav";
import type { WebDavFetch, WebDavFuseOptions } from "@poe-platform/safe-bash/fs/webdav";
import { createApplication, type LiteralConfiguration } from "./example.mjs";
import type { WireObservation } from "./https.mjs";

const config: LiteralConfiguration = JSON.parse(await readFile(process.argv[2]!, "utf8"));
const evidence = process.argv[3]!;
const provider = process.argv[4]!;
const events: WireObservation[] = [];
const app = await createApplication(config, events);
const settings: WebDavFuseOptions = { baseUrl: config.baseUrl, fetch: app.fetch, headers: { Authorization: config.authorization }, timeoutMs: 2000 };
const payload = new Uint8Array([0, 255, 128, 195, 169, 13, 10, 0, 65]);
const old = new Uint8Array([79, 76, 68]);
const rows: object[] = [];
const observations: object[] = [];
let paths: string[] = [];
let sequence = 0;
const url = (path: string) => new URL(path.slice(1), config.baseUrl).href;
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const isCode = (code: string) => (error: unknown) => error instanceof FsError && error.code === code;
async function wire(path: string, init: RequestInit): Promise<Response> {
  const headers = new Headers(init.headers); headers.set("Authorization", config.authorization);
  return app.fetch(url(path), { ...init, headers, redirect: "manual", credentials: "omit" });
}
async function seed() {
  const source = `/ind-${++sequence}-source`, target = `/ind-${sequence}-target`;
  paths.push(source, target);
  await writeFuseFile(app.native, source, payload); await writeFuseFile(app.native, target, old);
  const stable = Date.now() - 10000;
  await setattrFusePath(app.native, source, { atimeNs: BigInt(Math.round((stable) * 1_000_000)), mtimeNs: BigInt(Math.round((stable) * 1_000_000)) }); await setattrFusePath(app.native, target, { atimeNs: BigInt(Math.round((stable) * 1_000_000)), mtimeNs: BigInt(Math.round((stable) * 1_000_000)) });
  return { source, target };
}
async function unchanged(source: string, target: string) {
  assert.deepEqual(await readFuseFile(app.native, source), payload);
  assert.deepEqual(await readFuseFile(app.native, target), old);
}
async function discovery(path: string) {
  const response = await wire(path, { method: "PROPFIND", headers: { Depth: "0", "Content-Type": "application/xml" }, body: '<d:propfind xmlns:d="DAV:"><d:prop><d:lockdiscovery/></d:prop></d:propfind>' });
  const body = await response.text();
  observations.push({ kind: "lockdiscovery", path, status: response.status, body });
  return body;
}
async function witnesses() {
  const result: Record<string, unknown> = {};
  for (const path of paths) {
    try {
      const metadata = await hostStat(`${config.serverRoot}${path}`);
      const bytes = await readFile(`${config.serverRoot}${path}`);
      result[path] = { dev: metadata.dev, ino: metadata.ino, nlink: metadata.nlink, bytes: bytes.length <= 64 ? [...bytes] : undefined, size: bytes.length, sha256: hash(bytes) };
    } catch (error) { result[path] = { error: (error as NodeJS.ErrnoException).code }; }
  }
  return result;
}
async function row(name: string, boundary: string, operation: () => Promise<void>) {
  const start = events.length;
  paths = [];
  let failure: unknown;
  try { await operation(); } catch (error) { failure = error; }
  const record = { name, boundary, result: failure ? "fail" : "pass", error: failure instanceof Error ? { name: failure.name, message: failure.message, stack: failure.stack } : failure, events: events.slice(start), witnesses: await witnesses() };
  rows.push(record);
  console.log(JSON.stringify({ name, boundary, result: record.result, error: record.error }));
}

await row("root/subpath factories agree; stock host lacks cross-store retained authority", "public-package", async () => {
  assert.equal(RootWebDav, createWebDavFuseFileSystem);
  assert.match(import.meta.resolve("@poe-platform/safe-bash"), /\/consumer\/node_modules\/@poe-platform\/safe-bash\/dist\/safe-bash\/index.js$/);
  assert.match(import.meta.resolve("@poe-platform/safe-bash/fs/webdav"), /\/consumer\/node_modules\/@poe-platform\/safe-bash\/dist\/safe-bash\/fs\/webdav\/index.js$/);
  assert.equal(app.identityAuthority, "unavailable");
});
for (const method of ["copyFile", "rename"] as const) {
  await row(`default ${method} obeys the stock host identity boundary`, "public-positive", async () => {
    const { source, target } = await seed();
    if (method === "copyFile") {
      await assert.rejects(createNodeFsBridge(app.dav).copyFile(source, target), isCode("ENOTSUP"));
      await unchanged(source, target);
      return;
    }
    await createNodeFsBridge(app.dav).rename(source, target);
    assert.deepEqual(await readFuseFile(app.native, target), payload);
    if (method === "rename") await assert.rejects(statFusePath(app.native, source), isCode("ENOENT"));
    else assert.deepEqual(await readFuseFile(app.native, source), payload);
    assert.doesNotMatch(await discovery(target), /<(?:[\w-]+:)?activelock[ >]/);
  });
  for (const answer of ["unknown", "same", "throw", "abort"] as const) {
    await row(`${method} ${answer} retained authority has no destructive request`, "public-authority", async () => {
      const { source, target } = await seed();
      const controller = new AbortController();
      const marker = new FsError("EACCES");
      let calls = 0;
      const filesystem = createWebDavFuseFileSystem(settings);
      const domain = {};
      registerFuseIdentity(filesystem, async (ino, options) => {
        calls++; await filesystem.getattr(ino, undefined, options);
        if (answer === "throw") throw marker;
        if (answer === "abort") { controller.abort(marker); return undefined; }
        return answer === "same" ? { domain, node: domain } : undefined;
      });
      const start = events.length;
      const left = await resolveFusePath(filesystem, source), right = await resolveFusePath(filesystem, target);
      try {
        const comparison = compareFuseInodes(filesystem, left.ino, filesystem, right.ino, { signal: controller.signal });
        if (answer === "unknown") assert.equal(await comparison, undefined);
        else if (answer === "same") assert.equal(await comparison, true);
        else await assert.rejects(comparison, error => error === marker);
      } finally { await left.forget(); await right.forget(); }
      assert.equal(calls, answer === "unknown" || answer === "same" ? 2 : 1);
      assert.ok(!events.slice(start).some(event => ["LOCK", "PUT", "COPY", "MOVE", "DELETE"].includes(event.method)));
      await unchanged(source, target);
    });
  }
}

const mutations: [string, (body: string, target: string) => string][] = [
  ["unchanged valid body control", body => body],
  ["contradictory shared and exclusive scope", body => body.replace(/<(\w+:)?exclusive\s*\/>/, (match, prefix) => `${match}<${prefix ?? ""}shared/>`)],
  ["unknown read element preserves recognized write extension control", body => body.replace(/<(\w+:)?write\s*\/>/, (match, prefix) => `${match}<${prefix ?? ""}read/>`)],
  ["contradictory shared before exclusive scope", body => body.replace(/<(\w+:)?exclusive\s*\/>/, (match, prefix) => `<${prefix ?? ""}shared/>${match}`)],
  ["contradictory scope on MOVE", body => body.replace(/<(\w+:)?exclusive\s*\/>/, (match, prefix) => `${match}<${prefix ?? ""}shared/>`)],
  ["duplicate active grants", body => body.replace(/(<(?:\w+:)?activelock>[\s\S]*?<\/(?:\w+:)?activelock>)/, "$1$1")],
  ["wrong explicit root with encoded slash", (body, target) => body.replace(/<\/(\w+:)?activelock>/, (match, prefix) => `<${prefix ?? ""}lockroot><${prefix ?? ""}href>${url(target)}%2fother</${prefix ?? ""}href></${prefix ?? ""}lockroot>${match}`)],
  ["empty explicit root cannot be legacy absence", body => body.replace(/<\/(\w+:)?activelock>/, (match, prefix) => `<${prefix ?? ""}lockroot></${prefix ?? ""}lockroot>${match}`)],
  ["finite timeout overflow", body => body.replace(/Second-\d+/, "Second-4294967296")],
  ["zero depth", body => body.replace(/(<(?:\w+:)?depth>)infinity(<\/(?:\w+:)?depth>)/, "$10$2")],
];
for (const [name, mutate] of mutations) {
  await row(`malformed real LOCK: ${name}`, "injected-server-grant", async () => {
    const { source, target } = await seed();
    let captured = "";
    let reached = false;
    const grant: { token: string | null; status: number; changed: boolean } = { token: null, status: 0, changed: false };
    const altered: WebDavFetch = async (requestUrl, init) => {
      const response = await app.fetch(requestUrl, init);
      if (init.method !== "LOCK") return response;
      reached = true; grant.token = response.headers.get("Lock-Token"); grant.status = response.status;
      captured = await response.text();
      const modified = mutate(captured, target);
      grant.changed = modified !== captured;
      observations.push({ kind: "grant-mutation", name, original: captured, modified, token: grant.token, tokenCodedValid: /^<[^<>]+>$/.test(grant.token ?? ""), status: response.status });
      const headers = new Headers(response.headers);
      headers.set("Content-Length", String(Buffer.byteLength(modified)));
      const result = new Response(modified, { status: response.status, headers });
      Object.defineProperty(result, "url", { value: response.url });
      return result;
    };
    const filesystem = createWebDavFuseFileSystem({ ...settings, fetch: altered });
    const start = events.length;
    try {
      let rejection: unknown;
      try { await (name === "contradictory scope on MOVE" ? createNodeFsBridge(filesystem).rename(source, target) : writeFuseFile(filesystem, target, payload)); } catch (error) { rejection = error; }
      observations.push({ kind: "grant-result", name, error: rejection instanceof Error ? { name: rejection.name, message: rejection.message, code: (rejection as FsError).code } : rejection });
      assert.equal(reached, true);
      assert.equal(grant.status, 200, "actual service must grant before the injected validation check");
      assert.equal(grant.changed, name !== "unchanged valid body control", "fixture mutation reachability");
      if ((name === "unchanged valid body control" || name.startsWith("unknown read element")) && provider === "apache") {
        assert.equal(rejection, undefined);
        assert.deepEqual(await readFuseFile(app.native, target), payload);
        assert.deepEqual(await readFuseFile(app.native, source), payload);
        return;
      }
      assert.ok(rejection instanceof FsError, "malformed grant must reject at the typed product boundary");
      await unchanged(source, target);
      assert.ok(!events.slice(start).some(event => event.method === "PUT" || event.method === "COPY" || event.method === "MOVE"));
      if (provider === "apache") assert.doesNotMatch(await discovery(target), /<(?:[\w-]+:)?activelock[ >]/);
    } finally {
      if (grant.token) {
        const cleanup = await wire(target, { method: "UNLOCK", headers: { "Lock-Token": grant.token.startsWith("<") ? grant.token : `<${grant.token}>` } });
        observations.push({ kind: "test-cleanup-only", target, status: cleanup.status });
        await cleanup.body?.cancel();
      }
    }
  });
}

for (const method of ["COPY", "MOVE"]) {
  await row(`raw ${method} changed source validator preserves both native entries`, "server-conditional", async () => {
    const { source, target } = await seed();
    const before = await wire(source, { method: "GET" });
    const validator = before.headers.get("ETag")!; await before.body?.cancel();
    assert.match(validator, /^".+"$/);
    const changed = new Uint8Array([...payload, 99, 100, 101]);
    await writeFuseFile(app.native, source, changed);
    const response = await wire(source, { method, headers: { Destination: url(target), Overwrite: "T", "If-Match": validator } });
    const body = await response.text();
    observations.push({ kind: "changed-source", method, validator, status: response.status, body });
    assert.equal(response.status, 412);
    assert.deepEqual(await readFuseFile(app.native, source), changed);
    assert.deepEqual(await readFuseFile(app.native, target), old);
  });
}
await row("wrong authentication cannot mutate native target", "server-auth", async () => {
  const { source, target } = await seed();
  const filesystem = createWebDavFuseFileSystem({ ...settings, headers: { Authorization: "Basic Zml4dHVyZTppbnZhbGlk" } });
  await assert.rejects(writeFuseFile(filesystem, target, payload), isCode("EACCES"));
  await unchanged(source, target);
});
await row("exclusive creation cannot replace native target", "public-conditional", async () => {
  const { source, target } = await seed();
  await assert.rejects(writeFuseFile(app.dav, target, payload, { flag: "wx" }), isCode("EEXIST"));
  await unchanged(source, target);
});
await row("preabort does not contact service or consume upload", "public-cancel", async () => {
  const { source, target } = await seed();
  let pulls = 0;
  const input = { async *[Symbol.asyncIterator]() { pulls++; yield payload; } };
  const start = events.length;
  await assert.rejects(writeFuseFile(app.dav, target, input, { signal: AbortSignal.abort(new FsError("ECANCELED")) }), isCode("ECANCELED"));
  assert.equal(pulls, 0); assert.equal(events.length, start);
  await unchanged(source, target);
});
await row("abort during acquired LOCK body cancels and releases before transfer", "public-cancel", async () => {
  const { source, target } = await seed();
  const controller = new AbortController();
  let bodyCancelled = false;
  let entered!: () => void;
  const pending = new Promise<void>(resolve => { entered = resolve; });
  const delayed: WebDavFetch = async (requestUrl, init) => {
    const response = await app.fetch(requestUrl, init);
    if (init.method !== "LOCK") return response;
    const bytes = new Uint8Array(await response.arrayBuffer());
    const body = new ReadableStream<Uint8Array>({
      start(output) { output.enqueue(bytes.slice(0, 10)); entered(); },
      cancel() { bodyCancelled = true; },
    });
    const result = new Response(body, { status: response.status, headers: response.headers });
    Object.defineProperty(result, "url", { value: response.url });
    return result;
  };
  const filesystem = createWebDavFuseFileSystem({ ...settings, fetch: delayed });
  const start = events.length;
  const operation = writeFuseFile(filesystem, target, payload, { signal: controller.signal });
  const checking = assert.rejects(operation);
  await pending; await delay(10); controller.abort(new FsError("ECANCELED")); await checking;
  await delay(50);
  await unchanged(source, target);
  assert.ok(!events.slice(start).some(event => event.method === "COPY" || event.method === "PUT"));
  assert.equal(bodyCancelled, true);
  if (provider === "apache") assert.doesNotMatch(await discovery(target), /<(?:[\w-]+:)?activelock[ >]/);
});
await row("binary range and early close stop actual HTTP body", "public-stream", async () => {
  const { source } = await seed();
  const large = new Uint8Array(2 * 1024 * 1024);
  for (let index = 0; index < large.length; index++) large[index] = index % 251;
  await writeFuseFile(app.native, source, large);
  const bytes = await collectBytes(readFuseFileStream(app.dav, source, { start: 255, endExclusive: 512 }), { maxBytes: 257 });
  assert.deepEqual(bytes, large.slice(255, 512));
  const stream = readFuseFileStream(app.dav, source)[Symbol.asyncIterator]();
  assert.equal((await stream.next()).done, false);
  await stream.return?.(undefined);
  await delay(30);
  const get = events.findLast(event => event.method === "GET" && event.url === url(source))!;
  assert.equal(get.cancelled, true);
  assert.ok(get.downloadedBytes < large.length);
});
await row("inflight download abort closes HTTP body without source mutation", "public-cancel", async () => {
  const { source } = await seed();
  const large = new Uint8Array(2 * 1024 * 1024).fill(203);
  await writeFuseFile(app.native, source, large);
  const controller = new AbortController();
  const stream = readFuseFileStream(app.dav, source, { signal: controller.signal })[Symbol.asyncIterator]();
  await stream.next(); controller.abort(new FsError("ECANCELED"));
  await assert.rejects(stream.next(), isCode("ECANCELED"));
  await stream.return?.(undefined);
  await delay(30);
  const get = events.findLast(event => event.method === "GET" && event.url === url(source))!;
  assert.ok(get.aborted || get.cancelled);
  assert.deepEqual(await readFuseFile(app.native, source), large);
});
await row("response quota rejects instead of returning a prefix", "public-quota", async () => {
  const { source } = await seed();
  const filesystem = createWebDavFuseFileSystem({ ...settings, maxResponseBytes: 4 });
  await assert.rejects(readFuseFile(filesystem, source));
  assert.deepEqual(await readFuseFile(app.native, source), payload);
});
await row("first directory timestamp never reports unretained success", "public-timestamp-postcondition", async () => {
  const path = `/ind-directory-${++sequence}`;
  paths.push(path);
  await mkdirFusePath(app.native, path);
  await setattrFusePath(app.native, path, { atimeNs: BigInt(Math.round((Date.now() - 10000) * 1_000_000)), mtimeNs: BigInt(Math.round((Date.now() - 10000) * 1_000_000)) });
  const requested = 1_700_000_000_123;
  let error: unknown;
  try { await setattrFusePath(app.dav, path, { atimeNs: BigInt(Math.round((requested) * 1_000_000)), mtimeNs: BigInt(Math.round((requested) * 1_000_000)) }); } catch (caught) { error = caught; }
  const observed = await statFusePath(app.dav, path);
  observations.push({ kind: "timestamp", requested, observed, error: error instanceof FsError ? error.code : String(error) });
  if (error) assert.ok(isCode("EAGAIN")(error) || provider === "wsgidav" && isCode("ENOTSUP")(error));
  else { assert.equal(observed.atimeNs, BigInt(requested) * 1_000_000n); assert.equal(observed.mtimeNs, BigInt(requested) * 1_000_000n); }
});
await writeFile(`${evidence}/independent.json`, JSON.stringify({ provider, rows, observations, imports: { root: import.meta.resolve("@poe-platform/safe-bash"), webdav: import.meta.resolve("@poe-platform/safe-bash/fs/webdav") } }, (_key, value) => typeof value === "bigint" ? value.toString() : value, 2) + "\n");

await app.dispose();
