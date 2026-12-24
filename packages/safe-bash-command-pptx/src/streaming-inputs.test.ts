import { expect, it, vi } from "vitest";
import { defaultStorageCacheBytes, PagedStorageCache } from "@poe-code/safe-fs/storage";
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseDirectory, readFuseFile, resolveFusePath, writeFuseFile, type FuseRevision, type FuseStat } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource, FsError } from "safe-bash-contracts";
import { createPptxCommand, type PptxCommandEngine, type PptxRetainedInput } from "./index.js";

it.each([false, true])("inherits the shared input cache and spills only beyond its budget: %s", async spill => {
  const size = spill ? 2 * defaultStorageCacheBytes + 1 : defaultStorageCacheBytes / 2;
  const owner = createMemoryFuseFileSystem();
  await mkdirFusePath(owner, '/scratch');await writeFuseFile(owner, '/deck.pptx',new Uint8Array(size).fill(7));
  const source = await resolveFusePath(owner, '/deck.pptx');
  const fs=owner,sourceHandles=new Set<Awaited<ReturnType<typeof fs.open>>>();
  let opens=0,closes=0,spillWrites=0;
  const open=fs.open.bind(fs),release=fs.release.bind(fs),read=fs.read.bind(fs),write=fs.write!.bind(fs);
  vi.spyOn(fs,'open').mockImplementation(async(...args)=>{const fh=await open(...args);if(args[0]===source.ino){sourceHandles.add(fh);opens++;}return fh;});
  vi.spyOn(fs,'read').mockImplementation(async(...args)=>{expect(args[3]).toBeLessThanOrEqual(16384);return read(...args);});
  vi.spyOn(fs,'write').mockImplementation(async(...args)=>{spillWrites+=args[3].length;return write(...args);});
  vi.spyOn(fs,'release').mockImplementation(async(...args)=>{if(sourceHandles.delete(args[1]))closes++;await release(...args);});
  let retained: PptxRetainedInput | undefined;
  const engine: PptxCommandEngine = { async execute(request) {
    const input = retained = await request.streaming.openInput("deck.pptx", Infinity);
    expect(input.size).toBe(size);
    expect(await request.streaming.openInput("deck.pptx", Infinity)).toBe(input);
    expect((await input.read(input.size - 1, 100, { signal: request.signal }))).toEqual(new Uint8Array([7]));
    let count = 0;
    for await (const chunk of input.stream()) { expect(chunk.every(byte => byte === 7)).toBe(true); count += chunk.length; }
    expect(count).toBe(input.size);
    await request.streaming.stdout.write(new TextEncoder().encode("ok"));
    return { exitCode: 0 };
  } };
  const output: number[] = [];
  const args = createCommandArguments([]);
  const result = await createPptxCommand({ engine }).execute({ command: "pptx", args: args.args, argumentValues: args,
    cwd: "/", env: { TMPDIR: "/scratch" }, fs, stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(chunk) { output.push(...chunk); } }, stderr: { async write() {} } });
  expect(result.exitCode).toBe(0);
  expect(new TextDecoder().decode(new Uint8Array(output))).toBe("ok");
  expect(opens).toBe(1); expect(closes).toBe(1);
  if (spill) expect(spillWrites).toBeGreaterThan(defaultStorageCacheBytes);
  else expect(spillWrites).toBe(0);
  expect(await readFuseDirectory(owner, "/scratch")).toEqual([]);
  await expect(retained!.read(0, 1, { signal: new AbortController().signal })).rejects.toMatchObject({ code: "EBADF" });
  await source.forget();
});

it("snapshots stdin incrementally and applies a smaller limit to repeated input admission", async () => {
  const fs = createMemoryFuseFileSystem();
  let pulls = 0, ended = false;
  const engine: PptxCommandEngine = { async execute(request) {
    const input = await request.streaming.openInput("-", Infinity);
    expect(input.size).toBe(65536 * 20);
    await expect(request.streaming.openInput("-", 10)).rejects.toMatchObject({ code: "resource-limit" });
    expect((await input.read(65536 * 10, 1, { signal: request.signal }))[0]).toBe(10);
    return { exitCode: 0 };
  } };
  const args = createCommandArguments([]);
  const stdin = (async function* () {
    const chunk = new Uint8Array(65536);
    try { for (let n = 0; n < 20; n++) { pulls++; chunk.fill(n); yield chunk; } }
    finally { ended = true; }
  })();
  await createPptxCommand({ engine }).execute({ command: "pptx", args: args.args, argumentValues: args, cwd: "/", env: {}, fs,
    stdin, signal: new AbortController().signal, stdout: { async write() {} }, stderr: { async write() {} } });
  expect(pulls).toBe(20); expect(ended).toBe(true); expect(await readFuseDirectory(fs, "/")).toEqual([]);
});

it("preserves the engine failure when owned storage cleanup also fails", async () => {
  const owner = createMemoryFuseFileSystem();
  const primary = new Error("engine failed"), cleanup = new Error("cleanup failed");
  const fs=owner,release=fs.release.bind(fs);
  vi.spyOn(fs,'release').mockImplementation(async(...args)=>{await release(...args);throw cleanup;});
  const engine: PptxCommandEngine = { async execute(request) { await request.streaming.openInput("-", Infinity); throw primary; } };
  const args = createCommandArguments([]);
  await expect(createPptxCommand({ engine }).execute({ command: "pptx", args: args.args, argumentValues: args, cwd: "/", env: {}, fs,
    stdin: (async function* () { const chunk = new Uint8Array(16384); for (let n = 0; n <= defaultStorageCacheBytes / 16384; n++) yield chunk; })(),
    signal: new AbortController().signal, stdout: { async write() {} }, stderr: { async write() {} }
  })).rejects.toBe(primary);
  expect(await readFuseDirectory(owner, "/")).toEqual([]);
});

for (const mode of ["cancel", "changed", "limit"] as const) it(`closes retained input on ${mode} during admission`, async () => {
  const owner = createMemoryFuseFileSystem();
  await writeFuseFile(owner, "/deck", new Uint8Array(65537).fill(1));
  const controller = new AbortController(), reason = new Error("cancel read");
  let closed = 0, reads = 0;
  const fs={...owner},read=fs.read.bind(fs),release=fs.release.bind(fs),open=fs.open.bind(fs),handles=new Set<Awaited<ReturnType<typeof fs.open>>>();
  vi.spyOn(fs,'open').mockImplementation(async(...args)=>{const fh=await open(...args);handles.add(fh);return fh;});
  vi.spyOn(fs,'read').mockImplementation(async(...args)=>{reads++;const bytes=await read(...args);if(reads===1&&mode==='cancel')controller.abort(reason);if(reads===1&&mode==='changed')await writeFuseFile(owner, '/deck',new Uint8Array(65537).fill(2));return bytes;});
  vi.spyOn(fs,'release').mockImplementation(async(...args)=>{if(handles.delete(args[1]))closed++;await release(...args);});
  const engine: PptxCommandEngine = { async execute(request) {
    await request.streaming.openInput("deck", mode === "limit" ? 1 : Infinity);
    return { exitCode: 0 };
  } };
  const args = createCommandArguments([]);
  const run = Promise.resolve(createPptxCommand({ engine }).execute({ command: "pptx", args: args.args, argumentValues: args, cwd: "/", env: {}, fs,
    stdin: toByteSource(""), signal: controller.signal, stdout: { async write() {} }, stderr: { async write() {} } }));
  if (mode === "cancel") await expect(run).rejects.toBe(reason);
  else await expect(run).rejects.toMatchObject({ code: mode === "limit" ? "resource-limit" : "stale-input" });
  expect(closed).toBe(mode==="limit"?0:1);
  if (mode === "limit") expect(reads).toBe(0);
});

for (const changed of [false, true]) it(`admits opaque retained identities with fresh receipts and detects version changes: ${changed}`, async () => {
  const owner = createMemoryFuseFileSystem();
  await writeFuseFile(owner, "/deck", new Uint8Array([1, 2, 3]));
  const fs={...owner},read=fs.read.bind(fs),receipts=new WeakMap<FuseRevision,FuseRevision>();
  const fresh=(stat:FuseStat):FuseStat=>{const {ino:ignoredIno,dev:ignoredDev,identityDomain:ignoredDomain,...attr}=stat;if(attr.revision===undefined)return attr;const revision={} as FuseRevision;receipts.set(revision,attr.revision);return {...attr,revision};};
  vi.spyOn(fs,'lookup').mockImplementation(async(...args)=>{const entry=await owner.lookup(...args);return {...entry,attr:fresh(entry.attr)};});
  vi.spyOn(fs,'getattr').mockImplementation(async(ino,fh,options)=>{const expected=options?.expected;return fresh(await owner.getattr(ino,fh,expected===undefined?options:{...options,expected:receipts.get(expected)??expected}));});
  let changedOnce=false;
  vi.spyOn(fs,'read').mockImplementation(async(...args)=>{const bytes=await read(...args);if(changed&&!changedOnce){changedOnce=true;await writeFuseFile(owner, '/deck',new Uint8Array([4,5,6]));}return bytes;});
  const engine: PptxCommandEngine = { async execute(request) {
    const input = await request.streaming.openInput("deck", Infinity);
    expect(await input.read(0, 3, { signal: request.signal })).toEqual(new Uint8Array([1, 2, 3]));
    return { exitCode: 0 };
  } };
  const args = createCommandArguments([]);
  const run = Promise.resolve(createPptxCommand({ engine }).execute({ command: "pptx", args: args.args, argumentValues: args,
    cwd: "/", env: {}, fs, stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write() {} }, stderr: { async write() {} } }));
  if (changed) await expect(run).rejects.toMatchObject({ code: "stale-input" });
  else expect((await run).exitCode).toBe(0);
});

for (const mode of ["success", "unsupported", "late-unsupported", "changed", "limit", "cancel"] as const) it(`snapshots stream-only inputs with bounded caller storage: ${mode}`, async () => {
  const owner = createMemoryFuseFileSystem(), controller = new AbortController();
  await mkdirFusePath(owner, "/scratch");
  const chunks = Math.ceil(defaultStorageCacheBytes / 65536) + 1;
  const content=new Uint8Array(chunks*65536);for(let n=0;n<chunks;n++)content.fill(n,n*65536,(n+1)*65536);
  await writeFuseFile(owner, '/deck',content);
  const reason=new Error('cancel stream');let ended=false,spillBytes=0,reads=0;
  const fs={...owner},open=fs.open.bind(fs),read=fs.read.bind(fs),release=fs.release.bind(fs),write=fs.write!.bind(fs),sources=new Set<Awaited<ReturnType<typeof fs.open>>>();
  vi.spyOn(fs,'open').mockImplementation(async(...args)=>{const fh=await open(...args);sources.add(fh);return fh;});
  vi.spyOn(fs,'fileInfo').mockImplementation(async()=>({seekable:false}));
  vi.spyOn(fs,'read').mockImplementation(async(...args)=>{
    expect(args[3]).toBeLessThanOrEqual(16384);
    if(sources.has(args[1])){reads++;if(mode==='unsupported'||mode==='late-unsupported'&&reads>1)throw new FsError('ENOTSUP');}
    const bytes=await read(...args);
    if(sources.has(args[1])&&reads===1){if(mode==='cancel')controller.abort(reason);if(mode==='changed')await writeFuseFile(owner, '/deck',new Uint8Array(content.length).fill(8));}
    return bytes;
  });
  vi.spyOn(fs,'release').mockImplementation(async(...args)=>{if(sources.delete(args[1]))ended=true;await release(...args);});
  vi.spyOn(fs,'write').mockImplementation(async(...args)=>{expect(args[3].length).toBeLessThanOrEqual(16384);spillBytes+=args[3].length;return write(...args);});
  const engine: PptxCommandEngine = { async execute(request) {
    const input = await request.streaming.openInput("deck", mode === "limit" ? 1 : Infinity);
    if (mode === "success") {
      expect(input.size).toBe(chunks * 65536);
      let offset = 0;
      for await (const chunk of input.stream()) {
        expect(chunk.length).toBeLessThanOrEqual(16384);
        expect(chunk.every(byte => byte === Math.floor(offset / 65536) % 256)).toBe(true);
        offset += chunk.length;
      }
    } else expect(await input.read(0, 1, { signal: request.signal })).toEqual(new Uint8Array([9]));
    return { exitCode: 0 };
  } };
  const args = createCommandArguments([]);
  const run = Promise.resolve(createPptxCommand({ engine }).execute({ command: "pptx", args: args.args, argumentValues: args,
    cwd: "/", env: { TMPDIR: "/scratch" }, fs, stdin: toByteSource(""), signal: controller.signal,
    stdout: { async write() {} }, stderr: { async write() {} } }));
  if (mode === "cancel") await expect(run).rejects.toBe(reason);
  else if (mode === "success") expect((await run).exitCode).toBe(0);
  else await expect(run).rejects.toMatchObject({ code: mode === "limit" ? "resource-limit" : mode === "changed" ? "stale-input" : "io-failure" });
  expect(sources.size).toBe(0);
  if (mode === 'unsupported' || mode === 'late-unsupported' || mode === 'limit') expect(reads).toBe(mode === 'limit' ? 0 : mode === 'unsupported' ? 1 : 2);
  expect(ended).toBe(mode!=="limit");
  if (mode === "success") expect(spillBytes).toBeGreaterThan(defaultStorageCacheBytes);
  expect(await readFuseDirectory(owner, "/scratch")).toEqual([]);
});

for (const mode of ['replay', 'protected-first', 'protected-last', 'in-place'] as const) it(`keeps input identity after source-cache eviction: ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/inputs'); await mkdirFusePath(fs, '/scratch');
  for (let n = 0; n < 260; n++) await writeFuseFile(fs, `/inputs/${n}`, new Uint8Array([n % 256]));
  let opened = 0;
  const owner={...fs},open=owner.open.bind(owner);
  vi.spyOn(owner,'open').mockImplementation(async(...args)=>{opened++;return open(...args);});
  const engine: PptxCommandEngine = { async execute(request) {
    let earliest: PptxRetainedInput | undefined;
    for (let n = 0; n < 260; n++) { const input = await request.streaming.openInput(`/inputs/${n}`, Infinity); if (!n) earliest = input; }
    if (mode === 'replay') await writeFuseFile(fs, '/inputs/0', new Uint8Array([255]));
    const first = await request.streaming.openInput('/inputs/0', Infinity); expect(first).not.toBe(earliest);
    expect(await first.read(0, 1, { signal: request.signal })).toEqual(new Uint8Array([0])); expect(opened).toBe(260);
    await expect(request.streaming.openInput('/inputs/0', 0)).rejects.toMatchObject({ code: 'resource-limit' });
    if (mode !== 'replay') await request.publishOutput!({ ...(mode === 'in-place' ? { inputPath: '/inputs/0' } : {}), outputPath: mode === 'protected-last' ? '/inputs/259' : '/inputs/0', bytes: toByteSource(new Uint8Array([42])), originalBytes: first, inPlace: mode === 'in-place', force: true, dryRun: false });
    return { exitCode: 0 };
  } };
  const args = createCommandArguments([]), run = Promise.resolve(createPptxCommand({ engine }).execute({ command: 'pptx', args: args.args, argumentValues: args, cwd: '/', env: { TMPDIR: '/scratch' }, fs: owner, stdin: toByteSource(''), signal: new AbortController().signal, stdout: { async write() {} }, stderr: { async write() {} } }));
  if (mode.startsWith('protected')) await expect(run).rejects.toMatchObject({ code: 'io-failure' }); else expect((await run).exitCode).toBe(0);
  expect(await readFuseFile(fs, '/inputs/0')).toEqual(new Uint8Array([mode === 'replay' ? 255 : mode === 'in-place' ? 42 : 0])); expect(await readFuseDirectory(fs, '/scratch')).toEqual([]);
});

it("charges replay metadata and payloads to one shared cache and retires it", async () => {
  const fs = createMemoryFuseFileSystem(), caches = new Set<PagedStorageCache>();
  const open = vi.spyOn(fs, 'createAnonymous'), release = vi.spyOn(fs, 'release');
  const acquire = PagedStorageCache.prototype.acquire;
  const spy = vi.spyOn(PagedStorageCache.prototype, 'acquire').mockImplementation(function (this: PagedStorageCache) {
    caches.add(this);
    expect(this.residentBytes).toBeLessThanOrEqual(defaultStorageCacheBytes);
    return acquire.call(this);
  });
  const args = createCommandArguments([]);
  const engine: PptxCommandEngine = { async execute(request) {
    const input = await request.streaming.openInput('-', Infinity);
    // The payload fits exactly; catalog pages must evict from that same cache.
    expect(open).toHaveBeenCalled();
    expect(caches.size).toBe(1);
    for (const cache of caches) expect(cache.residentBytes).toBe(defaultStorageCacheBytes);
    expect(await input.read(0, 1, { signal: request.signal })).toEqual(Uint8Array.of(7));
    return { exitCode: 0 };
  } };
  try {
    await createPptxCommand({ engine }).execute({ command: 'pptx', args: args.args, argumentValues: args,
      cwd: '/', env: {}, fs, stdin: toByteSource(new Uint8Array(defaultStorageCacheBytes - 8).fill(7)),
      signal: new AbortController().signal, stdout: { async write() {} }, stderr: { async write() {} } });
    expect(release.mock.calls.length).toBe(open.mock.calls.length);
    for (const cache of caches) expect(cache.residentBytes).toBe(0);
    expect(await readFuseDirectory(fs, '/')).toEqual([]);
  } finally { spy.mockRestore(); }
});
