import assert from "node:assert/strict";
import test from "node:test";
import { createContext, runInContext } from "node:vm";
import { build } from "esbuild";
import { ByteCodecError, createByteCodec, type ByteCodecOptions } from "@poe-code/compression";
import { deflateRawSync } from "node:zlib";
import { inspectContainerOrWebp } from "./containers.js";
import { Resources, ResourceLimitError } from "./resources.js";

function zip(entries: { name: string; text: string; stored?: boolean; advertisedSize?: number }[]): Uint8Array {
  const locals: Buffer[] = [], directory: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name), plain = Buffer.from(entry.text);
    const data = entry.stored ? plain : deflateRawSync(plain);
    const local = Buffer.alloc(30), central = Buffer.alloc(46);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(entry.stored ? 0 : 8, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(entry.advertisedSize ?? plain.length, 22);
    local.writeUInt16LE(name.length, 26);
    central.writeUInt32LE(0x02014b50);
    central.writeUInt16LE(20, 4);
    central.set(local.subarray(4, 28), 6);
    central.writeUInt32LE(offset, 42);
    locals.push(local, name, data);
    directory.push(central, name);
    offset += local.length + name.length + data.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.reduce((sum, part) => sum + part.length, 0), 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...directory, end]);
}

const signal = new AbortController().signal;
const xml = '<properties><title>Budgeted title</title></properties>';

test("OpenDocument MIME identification skips compressed content.xml", () => {
  const mimeType = "application/vnd.oasis.opendocument.spreadsheet";
  const resources = new Resources({ signal, maxDecodedBytes: mimeType.length * 3 });
  const result = inspectContainerOrWebp(zip([
    { name: "mimetype", text: mimeType, stored: true },
    { name: "content.xml", text: "<r>" + "a".repeat(8192) + "</r>", advertisedSize: 1 },
  ]), "ODT", resources);
  assert.equal(result?.tags.find(tag => tag.name === "FileType")?.value, "ODS");
  assert.equal(resources.usage.decoded, mimeType.length * 3);
});

test("content.xml alone does not identify an OpenDocument text file", () => {
  const result = inspectContainerOrWebp(zip([{ name: "content.xml", text: "<r/>", stored: true }]), "ZIP", new Resources({ signal }));
  assert.deepEqual(result?.tags.map(tag => [tag.name, tag.value]), [["FileType", "ZIP"], ["MIMEType", "application/zip"]]);
});

test("ZIP identification skips compressed document bodies and unrelated XML", () => {
  const resources = new Resources({ signal, maxDecodedBytes: 0, maxRetainedBytes: 1024, maxWork: 1024 });
  const result = inspectContainerOrWebp(zip([
    { name: "word/document.xml", text: "<w>" + "a".repeat(4096) + "</w>", advertisedSize: 1 },
    { name: "unused.xml", text: "<unused>" + "b".repeat(4096) + "</unused>", advertisedSize: 1 },
  ]), "ZIP", resources);
  assert.equal(result?.tags.find(tag => tag.name === "FileType")?.value, "DOCX");
  assert.equal(resources.usage.decoded, 0);
});

for (const name of ["docProps/core.xml", "docProps/app.xml", "meta.xml", "book.opf", "mimetype"]) {
  for (const kind of ["decoded", "retained", "work"] as const) {
    test(`${name} inflation obeys ${kind} admission despite a forged size`, () => {
      const resources = new Resources({ signal,
        ...(kind === "decoded" ? { maxDecodedBytes: 4096 } : {}),
        ...(kind === "retained" ? { maxRetainedBytes: 4096 } : {}),
        ...(kind === "work" ? { maxWork: 4096 } : {}),
      });
      const archive = zip([{ name, text: "<w>" + "a".repeat(8192) + "</w>", advertisedSize: 1 }]);
      assert.throws(() => inspectContainerOrWebp(archive, "DOCX", resources),
        error => error instanceof ResourceLimitError && error.message.includes(kind));
      assert.ok(resources.usage[kind] <= 4096);
    });
  }
}

for (const stored of [false, true]) {
  test(`mimetype uses decoded and retained budgets (stored=${stored})`, () => {
    const archive = zip([{ name: "mimetype", text: "application/epub+zip", stored }]);
    assert.throws(() => inspectContainerOrWebp(archive, "ZIP", new Resources({ signal, maxDecodedBytes: 0 })), ResourceLimitError);
    assert.equal(inspectContainerOrWebp(archive, "ZIP", new Resources({ signal }))?.tags.find(tag => tag.name === "FileType")?.value, "EPUB");
  });
}

for (const [kind, limit] of [["decoded", "maxDecodedBytes"], ["retained", "maxRetainedBytes"], ["work", "maxWork"]] as const) {
  test(`ZIP member ${kind} admission is cumulative`, () => {
    const baseline = new Resources({ signal });
    inspectContainerOrWebp(zip([{ name: "docProps/core.xml", text: xml }]), "DOCX", baseline);
    const resources = new Resources({ signal, [limit]: baseline.usage[kind] });
    assert.throws(() => inspectContainerOrWebp(zip([
      { name: "docProps/core.xml", text: xml }, { name: "docProps/app.xml", text: xml },
    ]), "DOCX", resources), ResourceLimitError);
    assert.ok(resources.usage[kind] <= baseline.usage[kind]);
  });
}

test("ZIP decoding propagates cancellation during output admission", t => {
  const controller = new AbortController(), reason = new Error("cancel ZIP inflation");
  const resources = new Resources({ signal: controller.signal });
  const admit = resources.admit.bind(resources);
  t.mock.method(resources, "admit", (kind: keyof Resources["usage"], amount: number) => {
    if (kind === "decoded") controller.abort(reason);
    admit(kind, amount);
  });
  assert.throws(() => inspectContainerOrWebp(zip([{ name: "mimetype", text: "a".repeat(8192) }]), "ZIP", resources), error => error === reason);
});

test("ZIP metadata remains readable after an inflation budget failure", () => {
  const archive = zip([{ name: "docProps/core.xml", text: xml }]);
  assert.throws(() => inspectContainerOrWebp(archive, "DOCX", new Resources({ signal, maxRetainedBytes: 1024 })), ResourceLimitError);
  assert.equal(inspectContainerOrWebp(archive, "DOCX", new Resources({ signal }))?.tags.find(tag => tag.name === "Title")?.value, "Budgeted title");
});


test("ZIP decoder releases every reservation on success, limits, cancellation and corruption", async t => {
  let live = 0, allocations = 0, releases = 0;
  const output = await build({
    entryPoints: [new URL("./containers.ts", import.meta.url).pathname],
    bundle: true, platform: "browser", format: "iife", globalName: "containers", write: false,
    plugins: [{ name: "observe-codec-reservations", setup(builder) {
      builder.onResolve({ filter: /^@poe-code\/compression$/ }, () => ({ path: "codec", namespace: "observed" }));
      builder.onLoad({ filter: /.*/, namespace: "observed" }, () => ({ contents:
        "export const createByteCodec = globalThis.codec.createByteCodec; export const ByteCodecError = globalThis.codec.ByteCodecError;" }));
    } }],
  });
  const context = createContext({ TextEncoder, TextDecoder, codec: {
    ByteCodecError,
    createByteCodec(options: ByteCodecOptions) {
      assert.ok(options.memoryBudget, "the real decoder must receive pre-allocation admission");
      return createByteCodec({ ...options, memoryBudget: { reserve(bytes) {
        const release = options.memoryBudget!.reserve(bytes);
        live += bytes;
        allocations++;
        return () => { live -= bytes; releases++; release(); };
      } } });
    },
  } });
  runInContext(output.outputFiles[0]!.text, context);
  const inspect: typeof inspectContainerOrWebp = context.containers.inspectContainerOrWebp;
  for (const ending of ["success", "decoded", "retained", "work", "cancel", "corrupt"] as const) {
    await t.test(ending, t => {
      const controller = new AbortController(), reason = new Error("cancel during inflation");
      const resources = new Resources({ signal: controller.signal });
      const admit = resources.admit.bind(resources);
      t.mock.method(resources, "admit", (kind: keyof Resources["usage"], amount: number) => {
        if (live > 0) {
          if (ending === "cancel") controller.abort(reason);
          if (kind === ending) throw new ResourceLimitError("injected " + kind + " exhaustion");
        }
        admit(kind, amount);
      });
      const archive = zip([{ name: "docProps/core.xml", text: xml }]);
      // A reserved DEFLATE block type fails after the real backend was allocated.
      if (ending === "corrupt") archive[30 + "docProps/core.xml".length] = 7;
      const before = allocations;
      if (ending === "success" || ending === "corrupt") {
        const result = inspect(archive, "DOCX", resources);
        assert.equal(result?.tags.find(tag => tag.name === "Title")?.value, ending === "success" ? "Budgeted title" : undefined);
      } else {
        assert.throws(() => inspect(archive, "DOCX", resources), error => ending === "cancel" ? error === reason : error instanceof ResourceLimitError);
      }
      assert.ok(allocations > before, "exercise a live decoder");
      assert.equal(live, 0);
      assert.equal(releases, allocations);
    });
  }
  const before = allocations;
  inspect(zip([{ name: "word/document.xml", text: "a".repeat(8192), advertisedSize: 1 }]), "DOCX", new Resources({ signal }));
  assert.equal(allocations, before, "irrelevant members never create a decoder");
});
