import { compareFuseInodes, resolveFusePath } from "@poe-platform/safe-fs/core";
import { createNodeFsBridge } from "@poe-platform/safe-fs/node";
import { accessFusePath, linkFusePath, mkdirFusePath, readFuseDirectory, readFuseFile, readFuseFileStream, removeFusePath, renameFusePath, rmdirFusePath, setattrFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-platform/safe-bash";
import assert from "node:assert/strict";
import { readFile, writeFile, appendFile, readdir, readlink } from "node:fs/promises";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { FsError, createWebDavFuseFileSystem as RootWebDav, Shell, standardCommands, createMemoryFuseFileSystem, createMountFuseFileSystem, createReadOnlyFuseFileSystem } from "@poe-platform/safe-bash";
import { openRealFuseFileSystem } from "@poe-platform/safe-fs/fs/real";
import { createWebDavFuseFileSystem } from "@poe-platform/safe-bash/fs/webdav";
import type { WebDavFuseOptions, WebDavFetch } from "@poe-platform/safe-bash/fs/webdav";
import { createApplication, type LiteralConfiguration } from "./example.mjs";
import { createHttpsFetch, type WireObservation } from "./https.mjs";

const config: LiteralConfiguration = JSON.parse(await readFile(process.argv[2]!, "utf8"));
const evidence = process.argv[3]!;
const provider = process.argv[4]!;
const events: WireObservation[] = [];
const app = await createApplication(config, events);
const bytes = new Uint8Array(Array.from({ length: 256 }, (_, index) => index));
const text = (value: string) => new TextEncoder().encode(value);
const pause = (delay = 40) => new Promise<void>(resolve => setTimeout(resolve, delay));
const settle = () => provider === "apache" ? pause(2100) : Promise.resolve();
const headers = { Authorization: config.authorization };
const options: WebDavFuseOptions = { baseUrl: config.baseUrl, fetch: app.fetch, headers, timeoutMs: 5000 };
const plain = createWebDavFuseFileSystem(options);
const raw = async (method: string, path: string, extra: RequestInit = {}) => app.fetch(new URL(path, config.baseUrl).href,
  { ...extra, method, headers: { ...headers, ...Object.fromEntries(new Headers(extra.headers)) }, redirect: "manual", credentials: "omit" });
const rejectCode = (code: string) => (error: unknown) => { assert.ok(error instanceof FsError); assert.equal(error.code, code); return true; };
const rows: { name: string; kind: string; result: string; detail?: unknown; events: number[]; witnesses?: unknown }[] = [];
const observations: Record<string, unknown> = { identityAuthority: app.identityAuthority };
async function witness(path = config.serverRoot): Promise<Record<string, unknown>> {
  const result: Record<string, unknown> = {};
  for (const entry of await readdir(path, { withFileTypes: true })) {
    if (entry.name === ".DAV") continue;
    const full = `${path}/${entry.name}`;
    if (entry.isDirectory()) result[entry.name] = await witness(full);
    else if (entry.isSymbolicLink()) result[entry.name] = { symlink: await readlink(full) };
    else if (entry.isFile()) {
      const data = await readFile(full);
      result[entry.name] = { size: data.length, sha256: createHash("sha256").update(data).digest("hex"), ...(data.length <= 1024 ? { base64: data.toString("base64") } : {}) };
    }
  }
  return result;
}
async function row(name: string, kind: "positive" | "guard" | "refusal", operation: () => Promise<void>) {
  const start = events.length;
  let detail: unknown;
  try { await operation(); }
  catch (error) { detail = error instanceof Error ? { name: error.name, message: error.message, stack: error.stack, ...(error instanceof FsError ? { code: error.code, syscall: error.syscall, path: error.path, cause: String(error.cause) } : {}) } : String(error); }
  const operationEnd = events.length;
  const methods = events.slice(start, operationEnd).map(event => event.method);
  const lockObservations = [];
  for (const event of events.slice(start, operationEnd).filter(event => event.method === "LOCK")) {
    const response = await app.fetch(event.url, { method: "PROPFIND", headers: { ...headers, Depth: "0", "Content-Type": "application/xml" }, body: '<d:propfind xmlns:d="DAV:"><d:prop><d:lockdiscovery/></d:prop></d:propfind>', redirect: "manual", credentials: "omit" });
    lockObservations.push({ url: event.url, status: response.status, xml: await response.text() });
  }
  const result = { name, kind, result: detail ? "fail" : "pass", ...(detail ? { detail } : {}), events: [start, operationEnd], methods, nativeTransferDispatched: methods.some(method => method === "COPY" || method === "MOVE"), lockObservations, witnesses: await witness() };
  rows.push(result);
  await appendFile(`${evidence}/consumer.jsonl`, `${JSON.stringify(result, (_key, value) => typeof value === "bigint" ? value.toString() : value)}\n`);
  console.log(`${result.result} ${kind}: ${name}`);
}

await row("packed root and subpath public exports", "positive", async () => {
  assert.equal(RootWebDav, createWebDavFuseFileSystem);
  observations.publicImports = Object.fromEntries(["@poe-platform/safe-bash", "@poe-platform/safe-bash/fs/webdav"].map(name => [name, import.meta.resolve(name)]));
  for (const name of ["@poe-platform/safe-bash", "@poe-platform/safe-bash/fs/webdav"]) {
    assert.match(fileURLToPath(import.meta.resolve(name)), /consumer\/node_modules\/@poe-platform\/safe-bash\/dist\//);
  }
});
await row("HTTP Authorization and Cookie remain forbidden", "guard", async () => {
  for (const name of ["Authorization", "Cookie"]) assert.throws(() => createWebDavFuseFileSystem({ ...options, baseUrl: "http://127.0.0.1:1/dav/", headers: { [name]: "fixture" } }), rejectCode("EINVAL"));
});
await row("binary UTF8 percent space XML names and full listing", "positive", async () => {
  await mkdirFusePath(plain, "/names/deep", { recursive: true });
  for (const name of ["binary", "snow 雪.txt", "100% complete & <tag>.txt"]) {
    await writeFuseFile(plain, `/names/${name}`, bytes, { flag: "wx" });
    assert.deepEqual(await readFuseFile(plain, `/names/${name}`), bytes);
  }
  assert.deepEqual((await readFuseDirectory(plain, "/names/")).map(entry => new TextDecoder().decode(entry.name)), ["100% complete & <tag>.txt", "binary", "deep", "snow 雪.txt"]);
  assert.equal((await statFusePath(plain, "/names/deep/")).type, "directory");
  assert.equal((await statFusePath(plain, "/names/binary", { followFinal: false })).size, 256n);
});
await row("empty bytes and absent native COPY MOVE DELETE", "positive", async () => {
  await writeFuseFile(plain, "/empty-bytes", new Uint8Array());
  assert.equal((await readFuseFile(plain, "/empty-bytes")).length, 0);
  await createNodeFsBridge(plain).copyFile("/names/binary", "/native-copy");
  await renameFusePath(plain, "/native-copy", "/native-moved");
  assert.deepEqual(await readFuseFile(plain, "/native-moved"), bytes);
  await assert.rejects(statFusePath(plain, "/native-copy"), rejectCode("ENOENT"));
  await removeFusePath(plain, "/native-moved");
  await assert.rejects(statFusePath(plain, "/native-moved"), rejectCode("ENOENT"));
});
await row("native collection MOVE and explicit recursive DELETE", "positive", async () => {
  await mkdirFusePath(plain, "/collection/sub", { recursive: true });
  await writeFuseFile(plain, "/collection/sub/file", bytes);
  await renameFusePath(plain, "/collection", "/collection-moved");
  assert.deepEqual(await readFuseFile(plain, "/collection-moved/sub/file"), bytes);
  await assert.rejects(statFusePath(plain, "/collection"), rejectCode("ENOENT"));
  await removeFusePath(plain, "/collection-moved", { recursive: true });
  await assert.rejects(statFusePath(plain, "/collection-moved"), rejectCode("ENOENT"));
});
for (const policy of ["lock", "etag"] as const) for (const operation of ["copyFile", "rename"] as const) {
  await row(`${policy} native ${operation} existing target using provider validators`, "positive", async () => {
    const filesystem = policy === "lock" ? plain : createWebDavFuseFileSystem({ ...options, overwritePolicy: "etag" });
    const source = `/${policy}-${operation}-source`, target = `/${policy}-${operation}-target`;
    await writeFuseFile(plain, source, bytes); await writeFuseFile(plain, target, text("OLD"));
    await settle();
    await createNodeFsBridge(filesystem)[operation](source, target);
    assert.deepEqual(await readFuseFile(plain, target), bytes);
    if (operation === "rename") await assert.rejects(statFusePath(plain, source), rejectCode("ENOENT"));
    else assert.deepEqual(await readFuseFile(plain, source), bytes);
    const locks = await raw("PROPFIND", target.slice(1), { headers: { Depth: "0", "Content-Type": "application/xml" }, body: '<d:propfind xmlns:d="DAV:"><d:prop><d:lockdiscovery/></d:prop></d:propfind>' });
    assert.equal(locks.status, 207);
    assert.doesNotMatch(await locks.text(), /<(?:[\w-]+:)?activelock[ >]/);
  });
}
await row("exclusive create and COPY preserve existing bytes", "guard", async () => {
  await writeFuseFile(plain, "/exclusive", bytes, { flag: "wx" });
  await assert.rejects(writeFuseFile(plain, "/exclusive", text("BAD"), { flag: "wx" }), rejectCode("EEXIST"));
  await assert.rejects(createNodeFsBridge(plain).copyFile("/empty-bytes", "/exclusive", 1), rejectCode("EEXIST"));
  assert.deepEqual(await readFuseFile(plain, "/exclusive"), bytes);
});
await row("conditional append after provider validator stabilization", "positive", async () => {
  await writeFuseFile(plain, "/append", bytes); await settle();
  await writeFuseFile(plain, "/append", text("tail"), { flag: "a" });
  assert.deepEqual(await readFuseFile(plain, "/append"), new Uint8Array([...bytes, ...text("tail")]));
});
await row("file PROPPATCH persists virtual timestamps not native times", "positive", async () => {
  await writeFuseFile(plain, "/metadata", bytes); await settle();
  const nativeBefore = await statFusePath(app.native, "/metadata");
  await setattrFusePath(plain, "/metadata", { atimeNs: BigInt(Math.round((1234.5) * 1_000_000)), mtimeNs: BigInt(Math.round((-6789) * 1_000_000)) });
  const remote = await statFusePath(createWebDavFuseFileSystem(options), "/metadata");
  assert.equal(remote.atimeNs, 1_234_500_000n); assert.equal(remote.mtimeNs, -6_789_000_000n);
  assert.equal((await statFusePath(app.native, "/metadata")).mtimeNs, nativeBefore.mtimeNs);
  assert.deepEqual(await readFuseFile(plain, "/metadata"), bytes);
});
await row("directory timestamps provider-specific support", provider === "wsgidav" ? "refusal" : "positive", async () => {
  await mkdirFusePath(plain, "/directory-times"); await settle();
  if (provider === "wsgidav") await assert.rejects(setattrFusePath(plain, "/directory-times", { atimeNs: BigInt(Math.round((10) * 1_000_000)), mtimeNs: BigInt(Math.round((20) * 1_000_000)) }), rejectCode("ENOTSUP"));
  else {
    const inspect = async () => {
      const response = await raw("PROPFIND", "directory-times/", { headers: { Depth: "0", "Content-Type": "application/xml" }, body: '<d:propfind xmlns:d="DAV:"><d:prop><d:getetag/><v:timestamps xmlns:v="urn:virtual-bash:metadata"/></d:prop></d:propfind>' });
      return { status: response.status, xml: await response.text(), native: await statFusePath(app.native, "/directory-times"), nativeChildren: await readFuseDirectory(app.native, "/directory-times") };
    };
    const before = await inspect();
    try { await setattrFusePath(plain, "/directory-times", { atimeNs: BigInt(Math.round((10) * 1_000_000)), mtimeNs: BigInt(Math.round((20) * 1_000_000)) }); }
    finally { observations.directoryMetadata = { before, after: await inspect() }; }
    assert.equal((await statFusePath(plain, "/directory-times")).mtimeNs, 20_000_000n);
  }
});
if (provider === "apache") await row("directory timestamp mismatch reports EAGAIN without retry or byte loss", "guard", async () => {
  await mkdirFusePath(plain, "/directory-postcondition");
  await writeFuseFile(plain, "/directory-postcondition/sentinel", bytes); await settle();
  const start = events.length;
  await assert.rejects(setattrFusePath(plain, "/directory-postcondition", { atimeNs: BigInt(Math.round((10) * 1_000_000)), mtimeNs: BigInt(Math.round((20) * 1_000_000)) }), rejectCode("EAGAIN"));
  assert.deepEqual(events.slice(start).map(event => event.method), ["PROPFIND", "PROPPATCH", "PROPFIND"]);
  assert.deepEqual(await readFuseFile(app.native, "/directory-postcondition/sentinel"), bytes);
});
await row("directory timestamp second update after metadata-store initialization", provider === "wsgidav" ? "refusal" : "positive", async () => {
  await settle();
  if (provider === "wsgidav") await assert.rejects(setattrFusePath(plain, "/directory-times", { atimeNs: BigInt(Math.round((30) * 1_000_000)), mtimeNs: BigInt(Math.round((40) * 1_000_000)) }), rejectCode("ENOTSUP"));
  else { await setattrFusePath(plain, "/directory-times", { atimeNs: BigInt(Math.round((30) * 1_000_000)), mtimeNs: BigInt(Math.round((40) * 1_000_000)) }); assert.equal((await statFusePath(plain, "/directory-times")).mtimeNs, 40_000_000n); }
});
await row("404 bad authentication and configured readonly 403", "guard", async () => {
  await assert.rejects(readFuseFile(plain, "/missing"), rejectCode("ENOENT"));
  const bad = createWebDavFuseFileSystem({ ...options, headers: { Authorization: `Basic ${Buffer.from("fixture:wrong").toString("base64")}` } });
  await assert.rejects(statFusePath(bad, "/names/binary"), rejectCode("EACCES"));
  const readonly = createWebDavFuseFileSystem({ ...options, baseUrl: new URL("/readonly/", config.baseUrl).href });
  await assert.rejects(writeFuseFile(readonly, "/forbidden", bytes), rejectCode("EACCES"));
  await assert.rejects(statFusePath(app.native, "/forbidden"), rejectCode("ENOENT"));
  assert.ok(events.some(event => event.status === 401)); assert.ok(events.some(event => event.status === 403));
});
await row("empty rmdir refusal and no recursive fallback", "refusal", async () => {
  await mkdirFusePath(plain, "/keep-empty");
  const start = events.length;
  await assert.rejects(rmdirFusePath(plain, "/keep-empty"), rejectCode("ENOTSUP"));
  assert.ok(events.slice(start).every(event => event.method === "PROPFIND"));
  assert.equal((await statFusePath(app.native, "/keep-empty")).type, "directory");
});
await row("permissions and access advisory limitations", "refusal", async () => {
  await accessFusePath(plain, "/names/binary", 4);
  await assert.rejects(accessFusePath(plain, "/names/binary", 2), rejectCode("ENOTSUP"));
  await assert.rejects(setattrFusePath(plain, "/names/binary", { mode: 0o600 }), rejectCode("ENOTSUP"));
});
await row("response XML and entry budgets reject rather than truncate", "guard", async () => {
  await assert.rejects(statFusePath(createWebDavFuseFileSystem({ ...options, maxXmlBytes: 32 }), "/names/binary"), rejectCode("EFBIG"));
  await assert.rejects(readFuseDirectory(createWebDavFuseFileSystem({ ...options, maxEntries: 2 }), "/names"), rejectCode("EFBIG"));
  await assert.rejects(readFuseFile(createWebDavFuseFileSystem({ ...options, maxResponseBytes: 32 }), "/names/binary"), rejectCode("EFBIG"));
});
await row("Shell UTF8 pipeline preserves an existing target without host identity", "guard", async () => {
  await writeFuseFile(app.native, "/shell-target", text("OLD"));
  const result = await app.shell.exec("printf 'hello 雪\\n' | cat > /dav/shell-source; cp /dav/shell-source /native/shell-target; cat /dav/shell-target | cat");
  assert.equal(result.exitCode, 0); assert.equal(result.stdout, "OLD");
  assert.match(result.stderr, /ENOTSUP|not supported/i);
  assert.deepEqual(await readFuseFile(app.native, "/shell-source"), text("hello 雪\n"));
  assert.deepEqual(await readFuseFile(app.native, "/shell-target"), text("OLD"));
});
await row("Shell binary pipeline preserves an existing WebDAV target without host identity", "guard", async () => {
  await writeFuseFile(plain, "/shell-binary-target", text("OLD"));
  const result = await app.shell.exec("cat /dav/names/binary | cat > /dav/pipeline-binary; cp /native/names/binary /dav/shell-binary-target");
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /ENOTSUP|not supported/i);
  assert.deepEqual(await readFuseFile(app.native, "/pipeline-binary"), bytes);
  assert.deepEqual(await readFuseFile(plain, "/shell-binary-target"), text("OLD"));
});
await row("Shell MOVE across truthful views", "positive", async () => {
  await writeFuseFile(app.native, "/shell-mv-source", bytes);
  const result = await app.shell.exec("mv /native/shell-mv-source /dav/shell-mv-target");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(await readFuseFile(plain, "/shell-mv-target"), bytes);
  await assert.rejects(statFusePath(app.native, "/shell-mv-source"), rejectCode("ENOENT"));
});
await row("stock host cannot prove cross-view hardlink or symlink identity; aliases remain unchanged", "guard", async () => {
  await writeFuseFile(app.native, "/identity", bytes);
  await linkFusePath(app.native, "/identity", "/hardlink");
  await symlinkFusePath(app.native, "identity", "/symlink");
  for (const path of ["/identity", "/hardlink", "/symlink"]) {
    assert.deepEqual(await readFuseFile(app.alias, path), bytes);
    {
      const left = await resolveFusePath(app.dav, "/identity"), right = await resolveFusePath(app.alias, path);
      try { assert.equal(await compareFuseInodes(app.dav, left.ino, app.alias, right.ino, {}), undefined); }
      finally { await left.forget(); await right.forget(); }
    }
    const result = await app.shell.exec(`cp /dav/identity /alias${path}`);
    assert.notEqual(result.exitCode, 0); assert.match(result.stderr, /ENOTSUP|not supported/i);
    assert.deepEqual(await readFuseFile(app.native, "/identity"), bytes);
  }
  assert.equal((await statFusePath(app.native, "/symlink", { followFinal: false })).type, "symlink");
  assert.equal((await statFusePath(app.dav, "/symlink", { followFinal: false })).type, "file");
});
await row("unknown arbitrary Real/WebDAV relationship cannot overwrite", "guard", async () => {
  await writeFuseFile(app.native, "/unknown-target", text("PRESERVE"));
  const unknown = await openRealFuseFileSystem(config.serverRoot);
  {
      const left = await resolveFusePath(app.dav, "/identity"), right = await resolveFusePath(unknown, "/unknown-target");
      try { assert.equal(await compareFuseInodes(app.dav, left.ino, unknown, right.ino, {}), undefined); }
      finally { await left.forget(); await right.forget(); }
    }
  const filesystem = createMountFuseFileSystem([{ path: "/", core: createMemoryFuseFileSystem(), readOnly: false }, { path: "/dav", core: app.dav, readOnly: false }, { path: "/unknown", core: unknown, readOnly: false }]);
  const result = await new Shell({ fs: filesystem }).use(standardCommands()).exec("cp /dav/identity /unknown/unknown-target");
  assert.notEqual(result.exitCode, 0); assert.match(result.stderr, /not supported/i);
  assert.deepEqual(await readFuseFile(unknown, "/unknown-target"), text("PRESERVE"));
});
await row("readonly composition keeps unknown host identity and mutation policy", "guard", async () => {
  const readonly = createReadOnlyFuseFileSystem(app.alias);
  const mounted = createMountFuseFileSystem([{ path: "/", core: createMemoryFuseFileSystem(), readOnly: false }, { path: "/remote", core: app.dav, readOnly: false }, { path: "/readonly", core: readonly, readOnly: false }]);
  {
      const left = await resolveFusePath(mounted, "/remote/identity"), right = await resolveFusePath(mounted, "/readonly/hardlink");
      try { assert.equal(await compareFuseInodes(mounted, left.ino, mounted, right.ino, {}), undefined); }
      finally { await left.forget(); await right.forget(); }
    }
  await assert.rejects(writeFuseFile(readonly, "/identity", text("BAD")), rejectCode("EROFS"));
  assert.deepEqual(await readFuseFile(app.native, "/identity"), bytes);
});
await row("streamed upload copies producer chunks and waits for drain", "positive", async () => {
  const chunk = new Uint8Array(65536);
  const expected = new Uint8Array(chunk.length * 16);
  async function* producer() {
    for (let index = 0; index < 16; index++) { chunk.fill(index); expected.fill(index, index * chunk.length, (index + 1) * chunk.length); yield chunk; }
  }
  await writeFuseFile(plain, "/stream-upload", producer(), { flag: "wx" });
  assert.deepEqual(await readFuseFile(plain, "/stream-upload"), expected);
  const event = events.findLast(event => event.method === "PUT" && event.url.endsWith("/stream-upload"))!;
  assert.equal(event.uploadedBytes, expected.length); assert.ok(event.drains > 0);
});
await row("stream range chunks paused consumer and early return", "positive", async () => {
  const large = new Uint8Array(4 * 1024 * 1024).fill(37);
  await writeFuseFile(app.native, "/large", large);
  const source = readFuseFileStream(plain, "/large", { start: 10, endExclusive: large.length - 10, chunkSize: 16384 });
  try {
    const first = await source.next(); assert.ok(first.value instanceof Uint8Array);
    const firstChunk: Uint8Array = first.value;
    assert.ok(firstChunk.byteLength > 0 && firstChunk.byteLength <= 16384);
    assert.ok(firstChunk.every(value => value === 37));
    const event = events.findLast(event => event.method === "GET" && event.url.endsWith("/large"))!;
    const downloaded = event.downloadedBytes, pulls = event.pulls;
    await pause(); assert.equal(event.downloadedBytes, downloaded); assert.equal(event.pulls, pulls);
    assert.ok(downloaded <= 256 * 1024);
    await source.return(undefined); assert.ok(event.cancelled); assert.ok(downloaded < large.length);
  } finally { await source.return(undefined); }
  const chunks: Uint8Array[] = [];
  for await (const chunk of readFuseFileStream(plain, "/names/binary", { start: 2, endExclusive: 19, chunkSize: 5 })) { assert.ok(chunk.length <= 5); chunks.push(chunk); }
  assert.deepEqual(Buffer.concat(chunks), Buffer.from(bytes.slice(2, 19)));
});
await row("pre-abort has no requests or file effects", "guard", async () => {
  const count = events.length;
  const reason = new FsError("ENOENT");
  await assert.rejects(writeFuseFile(plain, "/pre-abort", bytes, { signal: AbortSignal.abort(reason) }), error => error === reason);
  assert.equal(events.length, count); await assert.rejects(statFusePath(app.native, "/pre-abort"), rejectCode("ENOENT"));
});
await row("active download abort while consumer paused", "guard", async () => {
  const controller = new AbortController();
  const stream = readFuseFileStream(plain, "/large", { signal: controller.signal });
  await stream.next(); controller.abort(new FsError("ECANCELED"));
  await assert.rejects(stream.next(), rejectCode("ECANCELED"));
  assert.ok(events.findLast(event => event.url.endsWith("/large") && event.method === "GET")!.aborted);
});
await row("per-request timeout closes a paused real download", "guard", async () => {
  const filesystem = createWebDavFuseFileSystem({ ...options, timeoutMs: 250 });
  const stream = readFuseFileStream(filesystem, "/large");
  try {
    await stream.next(); await pause(350);
    await assert.rejects(stream.next(), rejectCode("ETIMEDOUT"));
    assert.ok(events.findLast(event => event.url.endsWith("/large") && event.method === "GET")!.aborted);
  } finally { await stream.return(undefined); }
});
await row("late real response settlement is observed and cancelled", "guard", async () => {
  let entered!: () => void;
  const arrived = new Promise<void>(resolve => { entered = resolve; });
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const controller = new AbortController();
  const delayed: WebDavFetch = async (url, init) => {
    const response = await app.fetch(url, init);
    if (init.method === "GET") { entered(); await gate; }
    return response;
  };
  const filesystem = createWebDavFuseFileSystem({ ...options, fetch: delayed });
  const checking = assert.rejects(readFuseFile(filesystem, "/large", { signal: controller.signal }), rejectCode("ECANCELED"));
  await arrived; controller.abort(new FsError("ECANCELED")); await checking; release(); await pause();
  const event = events.findLast(event => event.url.endsWith("/large") && event.method === "GET")!;
  assert.ok(event.aborted); assert.ok(event.downloadedBytes < 4 * 1024 * 1024);
});
await row("upload cancellation bounds wait without rollback promise", "guard", async () => {
  const controller = new AbortController();
  let entered!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  async function* producer() { yield new Uint8Array(65536).fill(88); entered(); await gate; yield bytes; }
  const checking = assert.rejects(writeFuseFile(plain, "/cancel-upload", producer(), { signal: controller.signal }), rejectCode("ECANCELED"));
  await started; controller.abort(new FsError("ECANCELED")); await checking; release(); await pause(100);
  assert.ok(events.findLast(event => event.url.endsWith("/cancel-upload") && event.method === "PUT")!.aborted);
});
await row("TLS rejects unrelated CA and has no global mutation", "guard", async () => {
  const broken = createHttpsFetch(new URL(config.baseUrl).origin, new Uint8Array());
  await assert.rejects(broken(config.baseUrl, { method: "PROPFIND", redirect: "manual", credentials: "omit" }));
  assert.equal(process.env.NODE_TLS_REJECT_UNAUTHORIZED, undefined);
  assert.equal((await statFusePath(plain, "/names/binary")).size, 256n);
});

const summary = Object.fromEntries(["positive", "guard", "refusal"].map(kind => [kind, { pass: rows.filter(row => row.kind === kind && row.result === "pass").length, fail: rows.filter(row => row.kind === kind && row.result === "fail").length }]));
await writeFile(`${evidence}/consumer.json`, JSON.stringify({ provider, summary, rows, events, observations }, (_key, value) => typeof value === "bigint" ? value.toString() : value, 2), { flag: "wx" });
console.log(JSON.stringify(summary));

await app.dispose();
