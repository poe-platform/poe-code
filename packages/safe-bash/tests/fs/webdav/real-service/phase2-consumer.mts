import { compareFuseInodes, registerFuseIdentity, resolveFusePath } from "@poe-platform/safe-fs/core";
import { createNodeFsBridge } from "@poe-platform/safe-fs/node";
import { linkFusePath, readFuseFile, readlinkFusePath, removeFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-platform/safe-bash";
import assert from "node:assert/strict";
import { readFile, writeFile, appendFile } from "node:fs/promises";
import { FsError, Shell, standardCommands } from "@poe-platform/safe-bash";
import { createWebDavFuseFileSystem } from "@poe-platform/safe-bash/fs/webdav";
import type { WebDavFuseOptions, WebDavFetch } from "@poe-platform/safe-bash/fs/webdav";
import { createApplication, type LiteralConfiguration } from "./example.mjs";
import type { WireObservation } from "./https.mjs";

const config: LiteralConfiguration = JSON.parse(await readFile(process.argv[2]!, "utf8"));
const evidence = process.argv[3]!;
const provider = process.argv[4]!;
const events: WireObservation[] = [];
const app = await createApplication(config, events);
const payload = new Uint8Array([0, 255, 128, 65, 13, 10]);
const original = new Uint8Array([79, 76, 68]);
const paths = new Set<string>();
const observations: unknown[] = [];
const rows: { name: string; kind: string; result: string; detail?: unknown; methods: string[]; witnesses: unknown; lockWitnesses: unknown }[] = [];
const settings: WebDavFuseOptions = { baseUrl: config.baseUrl, fetch: app.fetch, headers: { Authorization: config.authorization }, timeoutMs: 5000 };
const reject = (code: string) => (error: unknown) => { assert.ok(error instanceof FsError); assert.equal(error.code, code); return true; };
const sleep = (delay: number) => new Promise<void>(resolve => setTimeout(resolve, delay));
async function seed(name: string) {
  const source = `/phase2-${name}-source`, target = `/phase2-${name}-target`;
  paths.add(source); paths.add(target);
  await writeFuseFile(app.native, source, payload); await writeFuseFile(app.native, target, original);
  return { source, target };
}
async function witnesses() {
  const output: Record<string, unknown> = {};
  for (const path of paths) {
    try {
      const stat = await statFusePath(app.native, path, { followFinal: false });
      output[path] = { type: stat.type, dev: stat.dev, ino: stat.ino, nlink: stat.nlink,
        bytes: [...await readFuseFile(app.native, path)], ...(stat.type === "symlink" ? { target: await readlinkFusePath(app.native, path) } : {}) };
    } catch (error) { output[path] = { error: error instanceof FsError ? error.code : String(error) }; }
  }
  return output;
}
async function row(name: string, kind: "positive" | "guard", operation: () => Promise<void>) {
  const start = events.length;
  const priorPaths = new Set(paths);
  let detail: unknown;
  try { await operation(); }
  catch (error) { detail = { message: String(error), ...(error instanceof FsError ? { code: error.code, path: error.path } : {}) }; }
  const end = events.length;
  const lockWitnesses: { path: string; body?: string; error?: string }[] = [];
  for (const path of paths) if (!priorPaths.has(path)) {
    try { lockWitnesses.push({ path, body: await discovery(path) }); }
    catch (error) { lockWitnesses.push({ path, error: String(error) }); detail ??= { witnessError: String(error) }; }
  }
  const result = { name, kind, result: detail ? "fail" : "pass", ...(detail ? { detail } : {}), methods: events.slice(start, end).map(event => event.method), witnesses: await witnesses(), lockWitnesses };
  rows.push(result); await appendFile(`${evidence}/phase2-consumer.jsonl`, `${JSON.stringify(result, (_key, value) => typeof value === "bigint" ? value.toString() : value)}\n`);
  console.log(`${result.result} ${kind}: ${name}`);
}
const wire: WebDavFetch = (url, init) => app.fetch(url, { ...init, headers: { Authorization: config.authorization, ...Object.fromEntries(new Headers(init.headers)) }, redirect: "manual", credentials: "omit" });
const url = (path: string) => new URL(path.slice(1), config.baseUrl).href;
const lockBody = '<d:lockinfo xmlns:d="DAV:"><d:lockscope><d:exclusive/></d:lockscope><d:locktype><d:write/></d:locktype></d:lockinfo>';
async function acquire(path: string) {
  const response = await wire(url(path), { method: "LOCK", headers: { Depth: "infinity", Timeout: "Second-60", "Content-Type": "application/xml" }, body: lockBody });
  const body = await response.text();
  observations.push({ method: "LOCK", path, status: response.status, headers: Object.fromEntries(response.headers), body });
  assert.equal(response.status, 200);
  return response.headers.get("lock-token")!;
}
async function unlock(path: string, token: string) {
  const response = await wire(url(path), { method: "UNLOCK", headers: { "Lock-Token": token.startsWith("<") ? token : `<${token}>` } });
  observations.push({ method: "UNLOCK", path, status: response.status, body: await response.text() });
}
async function discovery(path: string) {
  const response = await wire(url(path), { method: "PROPFIND", headers: { Depth: "0", "Content-Type": "application/xml" }, body: '<d:propfind xmlns:d="DAV:"><d:prop><d:lockdiscovery/></d:prop></d:propfind>' });
  const body = await response.text(); observations.push({ method: "PROPFIND-locks", path, status: response.status, body });
  return body;
}

for (const operation of ["copyFile", "rename"] as const) {
  await row(`default direct ${operation} with stock host identity limits`, "positive", async () => {
    const { source, target } = await seed(`distinct-${operation}`);
    if (operation === "copyFile") {
      await assert.rejects(createNodeFsBridge(app.dav).copyFile(source, target), reject("ENOTSUP"));
      assert.deepEqual(await readFuseFile(app.native, source), payload);
      assert.deepEqual(await readFuseFile(app.native, target), original);
      return;
    }
    await createNodeFsBridge(app.dav).rename(source, target);
    assert.deepEqual(await readFuseFile(app.native, target), payload);
    await assert.rejects(statFusePath(app.native, source), reject("ENOENT"));
    assert.doesNotMatch(await discovery(target), /<(?:[\w-]+:)?activelock[ >]/);
  });
  for (const alias of ["hardlink", "symlink"] as const) {
    await row(`direct ${operation} ${alias} refuses unproved identity before LOCK or mutation`, "guard", async () => {
      const { source, target } = await seed(`${operation}-${alias}`);
      await removeFusePath(app.native, target);
      if (alias === "hardlink") await linkFusePath(app.native, source, target);
      else await symlinkFusePath(app.native, source.slice(1), target);
      const start = events.length;
      const shell = new Shell({ fs: app.dav }).use(standardCommands());
      try {
        const result = await shell.exec((operation === "copyFile" ? "cp " : "mv ") + source + " " + target);
        assert.equal(result.exitCode, 1);
        assert.match(result.stderr, /ENOTSUP|not supported/i);
      } finally { await shell.dispose(); }
      assert.ok(events.slice(start).every(event => event.method === "PROPFIND"));
      assert.deepEqual(await readFuseFile(app.native, source), payload); assert.deepEqual(await readFuseFile(app.native, target), payload);
      assert.equal((await statFusePath(app.native, target, { followFinal: false })).type, alias === "symlink" ? "symlink" : "file");
    });
  }
  for (const outcome of ["error", "unknown", "cancel"] as const) {
    await row(`direct ${operation} native retained identity ${outcome} comparison precedes content`, "guard", async () => {
      const { source, target } = await seed(`${operation}-${outcome}`);
      const controller = new AbortController(); let calls = 0;
      const filesystem = createWebDavFuseFileSystem(settings);
      registerFuseIdentity(filesystem, async (ino, options) => {
        calls++; assert.equal(options.signal, controller.signal);
        await filesystem.getattr(ino, undefined, options);
        if (outcome === "error") throw new FsError("EACCES");
        if (outcome === "cancel") controller.abort(new FsError("ECANCELED"));
        return undefined;
      });
      const start = events.length;
      const left = await resolveFusePath(filesystem, source), right = await resolveFusePath(filesystem, target);
      try {
        const comparison = compareFuseInodes(filesystem, left.ino, filesystem, right.ino, { signal: controller.signal });
        if (outcome === "unknown") assert.equal(await comparison, undefined);
        else await assert.rejects(comparison, reject(outcome === "error" ? "EACCES" : "ECANCELED"));
      } finally { await left.forget(); await right.forget(); }
      assert.equal(calls, outcome === "unknown" ? 2 : 1);
      assert.ok(events.slice(start).every(event => event.method === "PROPFIND"));
      assert.deepEqual(await readFuseFile(app.native, source), payload); assert.deepEqual(await readFuseFile(app.native, target), original);
    });
  }
}
await row("retained self-identity propagates native authority errors", "guard", async () => {
  const { source } = await seed("self-error");
  const filesystem = createWebDavFuseFileSystem(settings);
  registerFuseIdentity(filesystem, () => { throw new FsError("EACCES"); });
  const entry = await resolveFusePath(filesystem, source);
  try { await assert.rejects(compareFuseInodes(filesystem, entry.ino, filesystem, entry.ino, {}), reject("EACCES")); }
  finally { await entry.forget(); }
  assert.deepEqual(await readFuseFile(app.native, source), payload);
});
await row("invalid native comparison is rejected without content mutation", "guard", async () => {
  const { source } = await seed("self-conflict");
  const filesystem = createWebDavFuseFileSystem(settings);
  Object.defineProperty(filesystem, "sameInode", { value: async () => "invalid" });
  const entry = await resolveFusePath(filesystem, source);
  try { await assert.rejects(compareFuseInodes(filesystem, entry.ino, filesystem, entry.ino, {}), reject("EIO")); }
  finally { await entry.forget(); }
  assert.deepEqual(await readFuseFile(app.native, source), payload);
});
await row("raw destination lock rejects an alias URL write", "guard", async () => {
  const { target } = await seed("locked-url-alias");
  const token = await acquire(target);
  try {
    const response = await wire(new URL(target.slice(1), config.aliasUrl).href, { method: "PUT", body: payload });
    observations.push({ method: "PUT-alias", path: target, status: response.status, body: await response.text() });
    assert.equal(response.status, 423);
    assert.deepEqual(await readFuseFile(app.native, target), original);
  } finally { await discovery(target); await unlock(target, token); }
});
await row("default overwrite cannot take another client's destination lock", "guard", async () => {
  const { source, target } = await seed("locked-conflict");
  const token = await acquire(target);
  try {
    await assert.rejects(writeFuseFile(app.dav, target, payload), reject("EBUSY"));
    assert.deepEqual(await readFuseFile(app.native, source), payload); assert.deepEqual(await readFuseFile(app.native, target), original);
  } finally { await discovery(target); await unlock(target, token); }
});
await row("late real LOCK cancellation cleans its grant without transfer", "guard", async () => {
  const { source, target } = await seed("late-lock");
  let enter!: () => void, release!: () => void;
  const entered = new Promise<void>(resolve => { enter = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  const controller = new AbortController();
  const delayed: WebDavFetch = async (url, init) => {
    const response = await app.fetch(url, init);
    if (init.method === "LOCK") { enter(); await gate; }
    return response;
  };
  const filesystem = createWebDavFuseFileSystem({ ...settings, fetch: delayed });
  const start = events.length;
  const checking = assert.rejects(writeFuseFile(filesystem, target, payload, { signal: controller.signal }), reject("ECANCELED"));
  await entered; controller.abort(new FsError("ECANCELED"));
  try { await checking; } finally { release(); }
  await sleep(100);
  assert.ok(!events.slice(start).some(event => event.method === "COPY" || event.method === "PUT"));
  assert.deepEqual(await readFuseFile(app.native, source), payload); assert.deepEqual(await readFuseFile(app.native, target), original);
  assert.doesNotMatch(await discovery(target), /<(?:[\w-]+:)?activelock[ >]/);
});
await writeFile(`${evidence}/phase2-consumer.json`, JSON.stringify({ provider, rows, events, observations, publicImports: { root: import.meta.resolve("@poe-platform/safe-bash"), webdav: import.meta.resolve("@poe-platform/safe-bash/fs/webdav") } }, (_key, value) => typeof value === "bigint" ? value.toString() : value, 2), { flag: "wx" });

await app.dispose();
