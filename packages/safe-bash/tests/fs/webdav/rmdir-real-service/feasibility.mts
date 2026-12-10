import { mkdirFusePath, readFuseDirectory, readFuseFile, readlinkFusePath, rmdirFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-platform/safe-bash";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { FsError, createReadOnlyFuseFileSystem, createOverlayFuseFileSystem, createMemoryFuseFileSystem } from "@poe-platform/safe-bash";
import type { WebDavFetch } from "@poe-platform/safe-bash/fs/webdav";
import { createApplication, type LiteralConfiguration } from "./example.mjs";
import type { WireObservation } from "./https.mjs";

const config: LiteralConfiguration = JSON.parse(await readFile(process.argv[2]!, "utf8"));
const evidence = process.argv[3]!, provider = process.argv[4]!;
const events: WireObservation[] = [], observations: unknown[] = [];
const app = await createApplication(config, events);
const payload = new Uint8Array([0, 255, 128, 65, 13, 10]);
const rows: object[] = [];
let paths: string[] = [];
const url = (path: string, alias = false) => new URL(path.slice(1), alias ? config.aliasUrl : config.baseUrl).href;
class UnsupportedGrant extends Error {}
const code = (expected: string) => (error: unknown) => error instanceof FsError && error.code === expected;
const wire: WebDavFetch = (requestUrl, init) => {
  const headers = new Headers(init.headers); headers.set("Authorization", config.authorization);
  return app.fetch(requestUrl, { ...init, headers, redirect: "manual", credentials: "omit", signal: AbortSignal.timeout(5000) });
};
async function response(method: string, path: string, headers: Record<string, string> = {}, body?: string | Uint8Array, alias = false) {
  const result = await wire(url(path, alias), { method, headers, ...(body === undefined ? {} : { body }) });
  const text = await result.text(); observations.push({ method, path, alias, status: result.status, headers: Object.fromEntries(result.headers), body: text });
  return { status: result.status, headers: result.headers, body: text };
}
async function witnesses() {
  const result: Record<string, unknown> = {};
  for (const path of paths) {
    try {
      const stat = await statFusePath(app.native, path.replace(/\/+$/, "") || "/", { followFinal: false });
      result[path] = { type: stat.type, dev: stat.dev, ino: stat.ino, ...(stat.type === "file" ? { bytes: [...await readFuseFile(app.native, path)] } : {}),
        ...(stat.type === "directory" ? { children: await readFuseDirectory(app.native, path) } : {}), ...(stat.type === "symlink" ? { target: await readlinkFusePath(app.native, path) } : {}) };
    } catch (error) { result[path] = { error: error instanceof FsError ? error.code : String(error) }; }
  }
  return result;
}
async function row(name: string, surface: "public" | "raw", kind: "positive" | "guard" | "refusal", operation: () => Promise<void>) {
  paths = []; const start = events.length, observationStart = observations.length;
  let result = "pass", error: unknown;
  try { await operation(); } catch (caught) { result = caught instanceof UnsupportedGrant ? "refused" : "fail"; error = { message: String(caught), ...(caught instanceof FsError ? { code: caught.code } : {}) }; }
  const post = await witnesses();
  for (const path of paths.filter(path => path.endsWith("/"))) await response("PROPFIND", path, { Depth: "0", "Content-Type": "application/xml" }, '<d:propfind xmlns:d="DAV:"><d:prop><d:lockdiscovery/></d:prop></d:propfind>');
  rows.push({ name, surface, kind, result, error, events: events.slice(start), observations: observations.slice(observationStart), witnesses: post });
  console.log(`${result} ${surface} ${kind}: ${name}`);
}
async function seed(name: string) {
  const path = `/rmdir-${name}/`; paths.push(path); await mkdirFusePath(app.native, path); return path;
}
async function withLock(path: string, operation: (token: string) => Promise<void>, timeout = "Second-60") {
  const grant = await response("LOCK", path, { Depth: "infinity", Timeout: timeout, "If-Match": "*", "Content-Type": "application/xml" }, '<d:lockinfo xmlns:d="DAV:"><d:lockscope><d:exclusive/></d:lockscope><d:locktype><d:write/></d:locktype></d:lockinfo>');
  assert.equal(grant.status, 200);
  const token = grant.headers.get("Lock-Token");
  if (!token || !/^<[a-z][a-z0-9+.-]*:[^<>\s]+>$/i.test(token)) throw new UnsupportedGrant("invalid actual Lock-Token: no operation or header repair");
  try {
    assert.match(grant.body, /<(?:\w+:)?exclusive\s*\/>/); assert.doesNotMatch(grant.body, /<(?:\w+:)?shared\b/);
    assert.match(grant.body, /<(?:\w+:)?write\s*\/>/); assert.match(grant.body, /<(?:\w+:)?depth>infinity<\//);
    await operation(token);
  } finally { await response("UNLOCK", path, { "Lock-Token": token }); }
}
const tagged = (path: string, token: string) => ({ If: `<${url(path)}> (${token})` });

await row("required public empty rmdir removes only directory", "public", "positive", async () => {
  const path = await seed("public-empty"); await rmdirFusePath(app.dav, path); await assert.rejects(statFusePath(app.native, path), code("ENOENT"));
});
await row("required public Shell rmdir removes empty directory", "public", "positive", async () => {
  const path = await seed("shell-empty"); const result = await app.shell.exec(`rmdir /dav${path}`); observations.push({ shell: result });
  assert.equal(result.exitCode, 0); await assert.rejects(statFusePath(app.native, path), code("ENOENT"));
});
await row("preexisting nonempty directory preserves child", "public", "guard", async () => {
  const path = await seed("nonempty"), child = `${path}child`; paths.push(child); await writeFuseFile(app.native, child, payload);
  await assert.rejects(rmdirFusePath(app.dav, path), code("ENOTEMPTY")); assert.deepEqual(await readFuseFile(app.native, child), payload);
});
await row("root file missing and preabort keep typed errors", "public", "guard", async () => {
  const path = await seed("errors"), child = `${path}file`; paths.push(child); await writeFuseFile(app.native, child, payload);
  await assert.rejects(rmdirFusePath(app.dav, "/"), code("EBUSY")); await assert.rejects(rmdirFusePath(app.dav, child), code("ENOTDIR"));
  await assert.rejects(rmdirFusePath(app.dav, `${path}missing`), code("ENOENT")); await assert.rejects(rmdirFusePath(app.dav, path, { signal: AbortSignal.abort(new FsError("ECANCELED")) }), code("ECANCELED"));
});
await row("readonly mounted-root and overlay-upper propagate safe refusal", "public", "guard", async () => {
  const path = await seed("wrappers");
  await assert.rejects(rmdirFusePath(createReadOnlyFuseFileSystem(app.dav), path), code("EROFS"));
  await assert.rejects(rmdirFusePath(app.mounted, "/dav"), code("EBUSY"));
  const overlay = createOverlayFuseFileSystem({ lower: createMemoryFuseFileSystem(), upper: app.dav });
  await assert.rejects(rmdirFusePath(overlay, path), code("ENOTSUP")); await statFusePath(app.native, path);
});
await row("locked empty collection DELETE primitive succeeds", "raw", "positive", async () => {
  const path = await seed("empty-delete");
  await withLock(path, async token => { assert.deepEqual(await readFuseDirectory(app.dav, path), []); assert.equal((await response("DELETE", path, tagged(path, token))).status, 204); });
  await assert.rejects(statFusePath(app.native, path), code("ENOENT"));
});
await row("late child before lock is visible and no DELETE occurs", "raw", "guard", async () => {
  const path = await seed("before-lock"), child = `${path}child`; paths.push(child); assert.deepEqual(await readFuseDirectory(app.dav, path), []);
  assert.equal((await response("PUT", child, {}, payload)).status, 201);
  await withLock(path, async () => { assert.equal((await readFuseDirectory(app.dav, path)).length, 1); });
  assert.deepEqual(await readFuseFile(app.native, child), payload);
});
await row("depth-infinity blocks descendant PUT MKCOL and URL aliases", "raw", "guard", async () => {
  const path = await seed("descendants"), nested = `${path}nested/`; paths.push(nested); await mkdirFusePath(app.native, nested);
  await withLock(path, async () => {
    const results = [];
    for (const alias of [false, true]) for (const method of ["PUT", "MKCOL"]) {
      const child = `${nested}${method}-${alias}${method === "MKCOL" ? "/" : ""}`; paths.push(child);
      const result = await response(method, child, {}, method === "PUT" ? payload : undefined, alias);
      results.push({ result, child, alias });
    }
    for (const { result, child, alias } of results) {
      if (result.status !== 423) {
        assert.equal(result.status, 207);
        assert.match(result.body, /<D:multistatus xmlns:D="DAV:">/);
        const entries = [...result.body.matchAll(/<D:href>([^<]+)<\/D:href>\s*<D:status>HTTP\/1\.1 (\d{3}) [^<]*<\/D:status>/g)]
          .map(match => ({ href: match[1]!.replace(/\/$/, ""), status: Number(match[2]) }));
        assert.equal((result.body.match(/<D:response>/g) ?? []).length, 2);
        assert.deepEqual(entries, [
          { href: new URL(url(child, alias)).pathname.replace(/\/$/, ""), status: 424 },
          { href: new URL(url(nested, alias)).pathname.replace(/\/$/, ""), status: 423 },
        ]);
      }
      await assert.rejects(statFusePath(app.native, child), code("ENOENT"));
    }
  });
});
await row("wrong token cannot recursively delete existing child", "raw", "guard", async () => {
  const path = await seed("wrong-token"), child = `${path}child`; paths.push(child); await writeFuseFile(app.native, child, payload);
  await withLock(path, async () => { assert.equal((await response("DELETE", path, tagged(path, "<opaquelocktoken:00000000-0000-4000-8000-000000000000>"))).status, 412); });
  assert.deepEqual(await readFuseFile(app.native, child), payload);
});
await row("expired token rejects deletion after a new child arrives", "raw", "guard", async () => {
  const path = await seed("expiry"), child = `${path}child`; paths.push(child);
  await withLock(path, async token => {
    assert.deepEqual(await readFuseDirectory(app.dav, path), []); await new Promise(resolve => setTimeout(resolve, 2200));
    assert.equal((await response("PUT", child, {}, payload)).status, 201);
    assert.equal((await response("DELETE", path, tagged(path, token))).status, 412);
    assert.deepEqual(await readFuseFile(app.native, child), payload);
  }, "Second-1");
});
await row("native child after locked listing must not be deleted", "raw", "guard", async () => {
  const path = await seed("native-writer"), child = `${path}late-child`; paths.push(child);
  await withLock(path, async token => {
    assert.deepEqual(await readFuseDirectory(app.dav, path), []); await writeFuseFile(app.native, child, payload);
    observations.push({ beforeDelete: await witnesses() });
    const result = await response("DELETE", path, tagged(path, token)); observations.push({ candidateDeleteStatus: result.status });
    assert.deepEqual(await readFuseFile(app.native, child), payload);
  });
});
await row("final host symlink collection mapping is not an empty-directory primitive", "raw", "guard", async () => {
  const path = await seed("symlink-target"), link = "/rmdir-symlink/"; paths.push(link);
  await symlinkFusePath(app.native, path.slice(1, -1), link.slice(0, -1));
  observations.push({ davType: (await statFusePath(app.dav, link)).type, nativeType: (await statFusePath(app.native, link.slice(0, -1), { followFinal: false })).type });
  await withLock(link, async token => {
    assert.deepEqual(await readFuseDirectory(app.dav, link), []); const result = await response("DELETE", link, tagged(link, token)); observations.push({ symlinkDeleteStatus: result.status });
    assert.equal((await statFusePath(app.native, link.slice(0, -1), { followFinal: false })).type, "symlink"); await statFusePath(app.native, path);
  });
});
await writeFile(`${evidence}/feasibility.json`, JSON.stringify({ provider, rows, imports: { root: import.meta.resolve("@poe-platform/safe-bash"), webdav: import.meta.resolve("@poe-platform/safe-bash/fs/webdav") } }, (_key, value) => typeof value === "bigint" ? value.toString() : value, 2), { flag: "wx" });

await app.dispose();
