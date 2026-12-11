import { openFuseFile, readFuseDirectory, readFuseFile, removeFusePath, resolveFusePath, statFusePath, type FuseFileHandle, type FuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import test from "node:test";
import { archiveCommands, csplitCommands, createMemoryFuseFileSystem, FsError, Shell } from "../../src/index.js";



function rpcAdapter(backend: FuseFileSystem, before?: (method: string, args: unknown[]) => Promise<void>) {
  const calls: string[] = [], readers = new Set<FuseFileHandle>();
  const ids = new WeakMap<object, number>(), objects = new Map<number, object>(), clients = new Map<number, object>();
  const clientIds = new WeakMap<object, number>();
  const token = (value: object): number => {
    let id = ids.get(value);
    if (id === undefined) { id = objects.size + 1; ids.set(value, id); objects.set(id, value); }
    return id;
  };
  const encode = (value: unknown, server: boolean): string => JSON.stringify(value, (key, item: unknown) => {
    if (key === "signal") return undefined;
    if (item === undefined) return { absent: true };
    if (typeof item === "number" && !Number.isFinite(item)) return { number: String(item) };
    if (typeof item === "bigint") return { integer: String(item) };
    if (item instanceof Uint8Array) return { bytes: [...item] };
    if (item && typeof item === "object") {
      const id = server ? ids.get(item) : clientIds.get(item);
      if (id !== undefined) return { reference: id };
      if (server && ["ino", "fh", "boundary", "revision", "identityDomain", "cleanup", "modeRestore"].includes(key)) return { reference: token(item) };
    }
    return item;
  });
  const decode = (value: string, server: boolean): unknown => JSON.parse(value, (_key, item: unknown) => {
    if (!item || typeof item !== "object") return item;
    if ("absent" in item) return undefined;
    if ("number" in item) return Number(item.number);
    if ("integer" in item) return BigInt(String(item.integer));
    if ("bytes" in item && Array.isArray(item.bytes)) return Uint8Array.from(item.bytes);
    if (!("reference" in item) || typeof item.reference !== "number") return item;
    const original = objects.get(item.reference);
    if (!original) throw new FsError("EBADF");
    if (server) return original;
    let client = clients.get(item.reference);
    if (!client) {
      client = {};
      clients.set(item.reference, client); clientIds.set(client, item.reference);
      for (const method of ["remove", "close", "restore"]) if (typeof Reflect.get(original, method) === "function") {
        Reflect.set(client, method, (...args: unknown[]) => request(`lease.${method}`, [client, ...args]));
      }
    }
    return client;
  });
  const request = async (method: string, args: unknown[]): Promise<unknown> => {
    calls.push(method);
    const input = [...args], source = method === "publish" ? input[2] : undefined;
    if (source !== undefined) input[2] = null;
    const copied = decode(encode(input, false), true) as unknown[];
    if (source !== undefined) copied[2] = source;
    const options = args.at(-1);
    if (options && typeof options === "object" && "signal" in options) Object.assign(copied.at(-1) as object, { signal: options.signal });
    await before?.(method, copied);
    const target = method.startsWith("lease.") ? copied.shift() as object : backend;
    const operation = method.startsWith("lease.") ? method.slice(6) : method;
    const result: unknown = await Reflect.apply(Reflect.get(target, operation), target, copied);
    if (method === "open" || method === "openSnapshot" || method === "opendir") token(result as object);
    if (method === "open" || method === "openSnapshot") readers.add(result as FuseFileHandle);
    if (method === "create" || method === "createAnonymous") readers.add((result as { fh: FuseFileHandle }).fh);
    if (method === "release") readers.delete(copied[1] as FuseFileHandle);
    return result === undefined ? undefined : decode(encode(result, true), false);
  };
  token(backend.root);
  const root = decode(encode(backend.root, true), false);
  const fs = new Proxy(backend, { get(target, method) {
    if (method === "root") return root;
    // getpath returns an optional process-local BytePath; callers can resolve names natively.
    if (method === "getpath") return undefined;
    const value: unknown = Reflect.get(target, method, target);
    return typeof value === "function" ? (...args: unknown[]) => request(String(method), args) : value;
  } });
  return { fs, calls, readers };
}

test("RPC retained native handles preserve opaque identity and bytes across pathname replacement", async () => {
  const backend = createMemoryFuseFileSystem(), input = Uint8Array.of(0, 255, 128, 10);
  await writeFuseFile(backend, "/input", input);
  const { fs, calls, readers } = rpcAdapter(backend);
  const observed = await resolveFusePath(fs, "/input"), reader = await openFuseFile(fs, "/input", { flag: "r" });
  try {
    const retained = await fs.getattr(reader.ino, reader.fh);
    assert.equal(reader.ino, observed.ino);
    assert.notEqual(retained, observed.attr);
    assert.equal(retained.revision, observed.attr.revision);
    const local = await backend.lookup(backend.root, new TextEncoder().encode("input"));
    assert.notEqual(reader.ino, local.ino);
    await backend.forget(local.ino, 1);
    await removeFusePath(backend, "/input"); await writeFuseFile(backend, "/input", Uint8Array.of(42));
    const replacement = await resolveFusePath(fs, "/input");
    try { assert.notEqual(replacement.ino, reader.ino); } finally { await replacement.forget(); }
    assert.deepEqual(await fs.read(reader.ino, reader.fh, 0n, input.length), input);
    assert.deepEqual(await readFuseFile(fs, "/input"), Uint8Array.of(42));
  } finally { await Promise.all([reader.release(), reader.release()]); await observed.forget(); }
  assert.equal(calls.filter(method => method === "open" || method === "openSnapshot").length, calls.filter(method => method === "release").length);
  assert.equal(readers.size, 0);
  await assert.rejects(fs.read(reader.ino, reader.fh, 0n, 1), { code: "EBADF" });
});

test("serialized native RPC preserves ZIP extraction and csplit ownership", async context => {
  const backend = createMemoryFuseFileSystem(), input = Uint8Array.of(0, 255, 10, 128, 1, 10);
  await writeFuseFile(backend, "/input", input);
  const { fs, calls, readers } = rpcAdapter(backend);
  const shell = new Shell({ fs }).use(archiveCommands()).use(csplitCommands());
  context.after(() => shell.dispose());
  for (const command of ["zip /bundle.zip /input", "unzip /bundle.zip -d /recovered", "csplit /recovered/input 2"]) {
    const result = await shell.exec(command);
    assert.equal(result.exitCode, 0, `${command}: ${result.stderr}`);
  }
  assert.deepEqual(await readFuseFile(backend, "/recovered/input"), input);
  assert.deepEqual(await readFuseFile(backend, "/xx00"), input.subarray(0, 3));
  assert.deepEqual(await readFuseFile(backend, "/xx01"), input.subarray(3));
  for (const method of ["lookup", "getattr", "open", "read", "release", "publish"]) assert.ok(calls.includes(method), method);
  assert.equal(readers.size, 0);
  assert.deepEqual((await readFuseDirectory(backend, "/")).map(entry => Buffer.from(entry.name).toString("utf8")).sort(), ["bundle.zip", "input", "recovered", "xx00", "xx01"]);
});

for (const command of ["zip /bundle.zip /input", "csplit /input 2"]) test(`RPC preserves native exclusive creation when publication is unavailable during ${command}`, async context => {
  const backend = createMemoryFuseFileSystem();
  await writeFuseFile(backend, "/input", Buffer.from("one\ntwo\n"));
  await writeFuseFile(backend, "/bundle.zip", Buffer.from("previous"));
  const core = backend, getattr = core.getattr.bind(core), lookup = core.lookup.bind(core);
  core.getattr = async (...args) => ({ ...await getattr(...args), atomicPublication: false });
  core.lookup = async (...args) => { const entry = await lookup(...args); return { ...entry, attr: { ...entry.attr, atomicPublication: false } }; };
  delete core.publish;
  const { fs, readers } = rpcAdapter(core);
  const shell = new Shell({ fs }).use(archiveCommands()).use(csplitCommands());
  context.after(() => shell.dispose());
  const result = await shell.exec(command);
  assert.equal(result.exitCode, command.startsWith("zip") ? 2 : 0, result.stderr);
  assert.deepEqual(await readFuseFile(backend, "/bundle.zip"), new TextEncoder().encode("previous"));
  assert.deepEqual((await readFuseDirectory(backend, "/")).map(entry => Buffer.from(entry.name).toString("utf8")).sort(), command.startsWith("zip") ? ["bundle.zip", "input"] : ["bundle.zip", "input", "xx00", "xx01"]);
  if (command.startsWith("csplit")) {
    assert.deepEqual(await readFuseFile(backend, "/xx00"), new TextEncoder().encode("one\n"));
    assert.deepEqual(await readFuseFile(backend, "/xx01"), new TextEncoder().encode("two\n"));
  }
  assert.equal(readers.size, 0);
});

for (const command of ["zip /bundle.zip /input", "csplit /input 2"]) test(`RPC conditional publication preserves a competing output during ${command}`, async context => {
  const backend = createMemoryFuseFileSystem();
  await writeFuseFile(backend, "/input", Buffer.from("one\ntwo\n"));
  const destination = command.startsWith("zip") ? "/bundle.zip" : "/xx00";
  let raced = false;
  const { fs, readers } = rpcAdapter(backend, async (method, args) => {
    if (!raced && method === (command.startsWith("zip") ? "publish" : "create") && new TextDecoder().decode(args[1] as Uint8Array) === destination.slice(1)) {
      raced = true; await writeFuseFile(backend, destination, Buffer.from("foreign owner"));
    }
  });
  const shell = new Shell({ fs }).use(archiveCommands()).use(csplitCommands());
  context.after(() => shell.dispose());
  const result = await shell.exec(command);
  assert.equal(raced, true);
  assert.notEqual(result.exitCode, 0);
  assert.deepEqual(await readFuseFile(backend, destination), new TextEncoder().encode("foreign owner"));
  assert.equal(readers.size, 0);
  if (command.startsWith("csplit")) await assert.rejects(statFusePath(backend, "/xx01", {followFinal:false}), { code: "ENOENT" });
});
