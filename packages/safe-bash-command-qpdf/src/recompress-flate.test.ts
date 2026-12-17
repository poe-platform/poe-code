import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, PdfMemoryBudget, dictGet } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

const input = new Uint8Array(readFileSync(new URL("./fixtures/recompress-small.pdf", import.meta.url)));
const multiStreamInput = new Uint8Array(readFileSync(new URL("./fixtures/recompress-streams.pdf", import.meta.url)));

async function run(route: string, source: Uint8Array, flags: string[]) {
  const args = ["in.pdf", ...flags, "out.pdf"], files = new Map([["in.pdf", source]]);
  if (route === "retained") {
    const fs = createMemoryFuseFileSystem();
    try {
      await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", source);
      const carrier = createCommandArguments(args), errors: Uint8Array[] = [];
      const result = await createQpdfCommand().execute({ command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
        signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write() { assert.fail("stdout"); } }, stderr: { async write(bytes) { errors.push(bytes.slice()); } } });
      assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
      for (const entry of await readFuseDirectory(fs, "/")) {
        const name = new TextDecoder().decode(entry.name);
        if (name.startsWith("out")) files.set(name, await readFuseFile(fs, `/${name}`));
      }
      assert.deepEqual(await readFuseFile(fs, "/in.pdf"), source);
      assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
    } finally { await fs.destroy(); }
  } else {
    const result = await (route === "sync" ? runQpdfCliSync : runQpdfCli)(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("in.pdf"), source);
  }
  return [...files].filter(([name]) => name.startsWith("out")).map(([, bytes]) => PdfDocument.load(bytes));
}

for (const route of ["buffered", "sync", "retained"]) {
  it(`${route}: recompresses the stored image without changing decoded bytes or pixels`, async () => {
    const original = PdfDocument.load(input);
    const image = [...original.cos.objects.values()].find(object => object.value.kind === "stream" && dictGet(object.value.dict, "Subtype")?.kind === "name")!.value;
    assert.equal(image.kind, "stream"); if (image.kind !== "stream") return;
    assert.equal(image.rawBytes.length, 12299);
    const payload = original.cos.decodeStream(image), pixels = original.renderPageToPng(0);
    assert.equal(payload.length, 12288);
    for (const flags of [[], ["--stream-data=compress"], ["--split-pages"], ["--linearize"], ["--object-streams=generate"]]) {
      const [output] = await run(route, input, ["--recompress-flate", ...flags]);
      const result = [...output!.cos.objects.values()].find(object => object.value.kind === "stream" && dictGet(object.value.dict, "Subtype")?.kind === "name")!.value;
      assert.equal(result.kind, "stream"); if (result.kind !== "stream") return;
      assert.ok(result.rawBytes.length < 100, `${result.rawBytes.length} encoded bytes`);
      assert.deepEqual(output!.cos.decodeStream(result), payload);
      assert.deepEqual(output!.renderPageToPng(0), pixels);
    }
  });

  it(`${route}: preserves stream policies and recompresses multiple eligible streams`, async () => {
    const plain = new TextEncoder().encode("q\n" + " ".repeat(256) + "Q\n"), runLength = new Uint8Array([0, 113, 128]);
    const doc = PdfDocument.load(multiStreamInput);
    const original = doc.getPages().map(page => {
      const stream = doc.cos.resolve(dictGet(page.dict, "Contents"));
      assert.equal(stream?.kind, "stream"); if (stream?.kind !== "stream") throw Error("Missing stream");
      return stream.rawBytes;
    });
    for (const [flags, recompress, specialized] of [
      [[], false, false], [["--recompress-flate"], true, false],
      [["--recompress-flate", "--decode-level=none"], false, false],
      [["--recompress-flate", "--stream-data=preserve"], false, false],
      [["--recompress-flate", "--decode-level=specialized"], true, true],
      [["--recompress-flate", "--split-pages"], true, false]
    ] as const) {
      const streams = (await run(route, multiStreamInput, [...flags])).flatMap(output => output.getPages().map(page => {
        const stream = output.cos.resolve(dictGet(page.dict, "Contents"));
        assert.equal(stream?.kind, "stream"); if (stream?.kind !== "stream") throw Error("Missing stream");
        return stream;
      }));
      assert.equal(streams[0]!.rawBytes.length < original[0]!.length, recompress);
      assert.ok(streams[1]!.rawBytes.length <= original[1]!.length);
      assert.deepEqual(PdfDocument.create().cos.decodeStream(streams[0]!), plain);
      assert.deepEqual(PdfDocument.create().cos.decodeStream(streams[1]!), plain);
      if (specialized) assert.deepEqual(PdfDocument.create().cos.decodeStream(streams[2]!), new Uint8Array([113]));
      else assert.deepEqual(streams[2]!.rawBytes, runLength);
      if (specialized) assert.deepEqual(PdfDocument.create().cos.decodeStream(streams[3]!), new Uint8Array([113]));
      else assert.deepEqual(streams[3]!.rawBytes, original[3]);
    }
  });
}

for (const mode of ["memory", "output", "cancel"] as const) it(`retained: ${mode} failure preserves input, destination, and scratch`, async () => {
  const seed = new TextEncoder().encode("KEEP"), controller = new AbortController(), fs = createMemoryFuseFileSystem(), memoryBudget = new PdfMemoryBudget(16 * 1024 * 1024);
  try {
    await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input); await writeFuseFile(fs, "/out.pdf", seed);
    const guarded = new Proxy(fs, { get(owner, key) {
      if (key === "write") return async (...args: Parameters<NonNullable<typeof fs.write>>) => {
        if (mode === "cancel") controller.abort(new Error("recompression cancelled"));
        return fs.write!(...args);
      };
      const value = Reflect.get(owner, key); return typeof value === "function" ? value.bind(owner) : value;
    } });
    const carrier = createCommandArguments(["in.pdf", "--recompress-flate", "out.pdf"]);
    await assert.rejects(async () => createQpdfCommand({ limits: mode === "memory" ? { maxMemoryBytes: 1024 } : mode === "output" ? { maxOutputBytes: 100 } : {} }).execute({
      command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: guarded, signal: controller.signal, memoryBudget,
      stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} }
    }), /memory|limit|cancel/i);
    assert.deepEqual(await readFuseFile(fs, "/in.pdf"), input); assert.deepEqual(await readFuseFile(fs, "/out.pdf"), seed);
    assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
    assert.equal(memoryBudget.liveBytes, 0);
  } finally { await fs.destroy(); }
});

for (const route of ["buffered", "sync"]) it(`${route}: recompression returns shared memory and preserves files on failure`, async () => {
  const files = new Map([["in.pdf", input], ["out.pdf", new TextEncoder().encode("KEEP")]]), before = new Map(files);
  const memoryBudget = new PdfMemoryBudget(16 * 1024 * 1024), args = ["in.pdf", "--recompress-flate", "out.pdf"];
  const options = { limits: { maxMemoryBytes: 1024 }, memoryBudget };
  if (route === "sync") assert.throws(() => runQpdfCliSync(args, files, options), /memory|limit/i);
  else await assert.rejects(runQpdfCli(args, files, undefined, undefined, options), /memory|limit/i);
  assert.equal(memoryBudget.liveBytes, 0); assert.deepEqual(files, before);
});

it("buffered: cancelled recompression preserves files and releases shared memory", async () => {
  const files = new Map([["in.pdf", input], ["out.pdf", new TextEncoder().encode("KEEP")]]), before = new Map(files);
  const memoryBudget = new PdfMemoryBudget(16 * 1024 * 1024), controller = new AbortController();
  const work = runQpdfCli(["in.pdf", "--recompress-flate", "out.pdf"], files, undefined, controller.signal, { memoryBudget });
  controller.abort(new Error("recompression cancelled"));
  await assert.rejects(work, /cancelled/);
  assert.equal(memoryBudget.liveBytes, 0); assert.deepEqual(files, before);
});

it("buffered: cancellation between split outputs preserves every destination", async context => {
  const controller = new AbortController(), seed = new TextEncoder().encode("KEEP");
  const files = new Map([["in.pdf", multiStreamInput], ...[1, 2, 3, 4].map(index => [`out-${index}.pdf`, seed] as const)]);
  const before = new Map(files);
  const set = Map.prototype.set;
  context.mock.method(Map.prototype, "set", function(this: Map<unknown, unknown>, name: unknown, bytes: unknown) {
    if (name === "out-1.pdf" && bytes !== seed) controller.abort(new Error("cancel split recompression"));
    return set.call(this, name, bytes);
  });
  await assert.rejects(runQpdfCli(["in.pdf", "--recompress-flate", "--split-pages", "out.pdf"], files, undefined, controller.signal), /cancel split/);
  assert.deepEqual(new Map(files), before);
});
