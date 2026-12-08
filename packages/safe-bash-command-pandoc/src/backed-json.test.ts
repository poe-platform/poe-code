import {expect, it, vi} from "vitest";
import {MemoryFileSystem} from "@poe-code/safe-fs/fs/memory";
import {PagedStorage} from "safe-bash-io-engine/storage";
import {BackedJson} from "./backed-json.js";
import {ExecutionContext} from "./execution.js";

it("serializes spilled nested values and streamed strings with exact JSON escaping", async () => {
  const fs = new MemoryFileSystem(), nativeFs = fs.fuse!;
  const context = new ExecutionContext("convert", {});
  const storage = new PagedStorage({fs: nativeFs, cwd: "/", env: {}, signal: new AbortController().signal}, 1);
  const tree = new BackedJson(storage, units => context.cooperate(units));
  const string = 'a'.repeat(4095) + '😀\n\u0000"\\\ud800x\udc00' + "é".repeat(20000);
  try {
    await tree.begin("object");
    await tree.key("payload");
    await tree.begin("string");
    for (let offset = 0; offset < string.length; offset += 113) await tree.text(string.slice(offset, offset + 113));
    await tree.end();
    await tree.key("nested");
    await tree.value([null, true, false, -2.5, [], {}, {a: [1, "x"]}]);
    await tree.end();
    let output = "";
    for await (const bytes of tree.chunks()) {
      expect(bytes.length).toBeLessThanOrEqual(16384);
      output += new TextDecoder().decode(bytes);
    }
    expect(output).toBe(JSON.stringify({payload: string, nested: [null, true, false, -2.5, [], {}, {a: [1, "x"]}]}));
    let again = "";
    for await (const bytes of tree.chunks()) again += new TextDecoder().decode(bytes);
    expect(again).toBe(output);
  } finally {await storage.close(); await context.close();}
  expect(await fs.readdir("/")).toEqual([]);
});

it("constructs and traverses deep trees without retaining a traversal stack", async () => {
  const fs = new MemoryFileSystem(), nativeFs = fs.fuse!;
  const context = new ExecutionContext("convert", {});
  const storage = new PagedStorage({fs: nativeFs, cwd: "/", env: {}, signal: new AbortController().signal}, 1);
  const tree = new BackedJson(storage, units => context.cooperate(units));
  try {
    for (let index = 0; index < 1200; index++) await tree.begin("array");
    await tree.value("leaf");
    for (let index = 0; index < 1200; index++) await tree.end();
    let output = "";
    for await (const bytes of tree.chunks()) output += new TextDecoder().decode(bytes);
    expect(output).toBe("[".repeat(1200) + '"leaf"' + "]".repeat(1200));
  } finally {await storage.close(); await context.close();}
  expect(await fs.readdir("/")).toEqual([]);
});

it("observes timer cancellation while serializing a long stored string", async () => {
  const fs = new MemoryFileSystem(), nativeFs = fs.fuse!;
  const controller = new AbortController();
  const context = new ExecutionContext("convert", {signal: controller.signal});
  const storage = new PagedStorage({fs: nativeFs, cwd: "/", env: {}, signal: controller.signal}, 1);
  const tree = new BackedJson(storage, units => context.cooperate(units));
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await tree.value("x".repeat(100000));
    timer = setTimeout(() => controller.abort(), 0);
    let emitted = 0;
    await expect((async () => {
      for await (const bytes of tree.chunks()) emitted += bytes.length;
    })()).rejects.toMatchObject({code: "E_CANCELLED"});
    expect(emitted).toBeLessThan(100000);
  } finally {
    clearTimeout(timer);
    await storage.close(); await context.close();
  }
  expect(await fs.readdir("/")).toEqual([]);
});

it("navigates and serializes a retained subtree without collecting siblings", async () => {
  const fs = new MemoryFileSystem(), nativeFs = fs.fuse!;
  const context = new ExecutionContext("convert", {});
  const storage = new PagedStorage({fs: nativeFs, cwd: "/", env: {}, signal: new AbortController().signal}, 1);
  const tree = new BackedJson(storage, units => context.cooperate(units));
  try {
    await tree.value({before: "x".repeat(20000), selected: {nested: [1, "two"]}, after: null});
    const selected = await tree.property(tree.rootPosition, "selected");
    expect(selected).toBeGreaterThan(0);
    expect(await tree.property(tree.rootPosition, "absent")).toBeUndefined();
    let output = "";
    for await (const chunk of tree.chunks(selected)) output += new TextDecoder().decode(chunk);
    expect(output).toBe('{"nested":[1,"two"]}');
    const nested = await tree.property(selected!, "nested");
    const children = [];
    for await (const position of tree.children(nested!)) children.push(await tree.smallText(position, 8));
    expect(children).toEqual(["1", "two"]);
    const before = await tree.property(tree.rootPosition, "before");
    expect(await tree.smallText(before!, 8)).toBeUndefined();
  } finally {await storage.close(); await context.close();}
});


it("appends long scalars sequentially without rereading evicted headers per chunk", async () => {
  const fs = new MemoryFileSystem(), nativeFs = fs.fuse!;
  let reads = 0;
  const nativeRead = nativeFs.read.bind(nativeFs);

  vi.spyOn(nativeFs, "read").mockImplementation(async (...args) => {reads++; return nativeRead(...args);});
  const storage = new PagedStorage({fs: nativeFs, cwd: "/", env: {}, signal: new AbortController().signal}, 1);
  const tree = new BackedJson(storage, async () => {});
  try {
    await tree.begin("array");
    await expect(tree.text("invalid")).rejects.toThrow("Text requires a scalar");
    await tree.begin("string");
    const text = "x".repeat(4096);
    for (let index = 0; index < 128; index++) await tree.text(text);
    await tree.end();
    await expect(tree.text("invalid")).rejects.toThrow("Text requires a scalar");
    await tree.end();
    // Only final header updates may reread existing pages during construction.
    expect(reads).toBeLessThanOrEqual(4);
    let count = 0;
    for await (const chunk of tree.chunks()) count += chunk.length;
    expect(count).toBe(128 * 4096 + 4);
  } finally {await storage.close();}
  expect(await fs.readdir("/")).toEqual([]);
});
