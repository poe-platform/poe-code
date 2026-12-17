import { expect, it } from "vitest";
import { BytePath } from "@poe-code/safe-fs/contracts";
import { createResourceIO } from "./index.js";

it("preserves non-UTF-8 file URI bytes without aliasing replacement characters", async () => {
  const paths: unknown[] = [];
  const io = createResourceIO({ cwd: "/", filesystem: {
    async read(path) { paths.push(path); return [Uint8Array.of(42)]; },
    async write(path) { paths.push(path); }
  } });
  const signal = new AbortController().signal;
  for await (const bytes of await io.read("file:///%FF.csv", signal)) expect(bytes).toEqual(Uint8Array.of(42));
  await io.write("file:///%FE.csv", Uint8Array.of(42), signal);
  expect(paths.map(path => path instanceof BytePath ? [...path.bytes()] : path)).toEqual([
    [47, 255, 46, 99, 115, 118], [47, 254, 46, 99, 115, 118]
  ]);
  await io.read("file:///%EF%BF%BD.csv", signal);
  expect(paths[2]).toBe("/�.csv");
  await expect(io.read("file:///%FF%00.csv", signal)).rejects.toThrow("Operation not supported");
  await expect(io.read("file:///%FF%2f.csv", signal)).rejects.toThrow("Operation not supported");
  expect(paths).toHaveLength(3);
});

it("resolves byte filenames relative to the virtual cwd without interpreting percent escapes", async () => {
  const { resourceUri } = await import("../resource-uri.js");
  expect(resourceUri(Uint8Array.of(255, 37, 35, 63, 46, 99, 115, 118), "/é")).toBe("file:///%C3%A9/%FF%25%23%3F.csv");
  expect(resourceUri(Uint8Array.of(47, 47, 255), "/é")).toBe("file:///%FF");
  expect(resourceUri(new TextEncoder().encode("../é.csv"), "/dir")).toBe("file:///%C3%A9.csv");
});

it("retains byte-named inputs and atomically publishes byte-named outputs", async () => {
  const { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } = await import("@poe-code/safe-fs");
  const { createVfsInput } = await import("./retained-input.js");
  const { createVfsOutput } = await import("./publication.js");
  const memory = createMemoryFuseFileSystem();
  // Adapt only directory names: the memory backend requires UTF-8, while FUSE
  // accepts arbitrary non-NUL filename bytes. Retained handles/publication are real.
  const key = (name: Uint8Array) => new TextEncoder().encode(Buffer.from(name).toString("hex"));
  const fs = { ...memory,
    lookup: ((parent, name, options) => memory.lookup(parent, key(name), options)) as typeof memory.lookup,
    create: ((parent, name, options) => memory.create!(parent, key(name), options)) as NonNullable<typeof memory.create>,
    publish: ((parent, name, source, options) => memory.publish!(parent, key(name), source, options)) as NonNullable<typeof memory.publish>
  };
  const input = new BytePath(Uint8Array.of(47, 255));
  const output = new BytePath(Uint8Array.of(47, 254));
  const content = Uint8Array.of(42);
  await writeFuseFile(fs, input, content);
  await writeFuseFile(fs, "/�", Uint8Array.of(99));
  const cleanup: (() => void | Promise<void>)[] = [];
  const context = { signal: new AbortController().signal, own: (close: () => void | Promise<void>) => { cleanup.push(close); },
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 100, outputBytes: 100, cells: 10, sheets: 2, operations: 20 } };
  try {
    const source = await createVfsInput(fs)(input, context);
    expect(source).toBeDefined();
    expect(await source!.read(0, 1)).toEqual(content);
    const destination = await createVfsOutput(fs)(output, context);
    await destination.write(content);
    await destination.close();
    expect(await readFuseFile(fs, output)).toEqual(content);
    expect(await readFuseFile(fs, input)).toEqual(content);
    expect(await readFuseFile(fs, "/�")).toEqual(Uint8Array.of(99));
  } finally { for (const close of cleanup.reverse()) await close(); await memory.destroy(); }
});

it("reports canonical local output identities for filesystem errors", async () => {
  const io = createResourceIO({ cwd: "/", filesystem: {
    async read() { return []; },
    async write() { throw Object.assign(new Error("denied"), { code: "EACCES" }); }
  } });
  for (const path of ["a%20b", "%FF.csv"]) {
    await expect(io.write(`file://other/${path}#fragment`, new Uint8Array(), new AbortController().signal))
      .rejects.toThrow(`E Can't open 'file:///${path}' for writing: Permission denied`);
  }
});
