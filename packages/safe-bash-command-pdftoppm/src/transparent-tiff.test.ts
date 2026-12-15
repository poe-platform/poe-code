import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, createQuotaFuseFileSystem } from "@poe-code/safe-fs";
import type { FuseFileHandle, FuseFileSystem } from "@poe-code/safe-fs/contracts";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, cosDict, cosNumber, dictSet, decodePng, decodeFlate, decodeLzw, decodeRunLength } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createPdftocairoCommand, runPdftocairoCli, runPdftocairoCliSync } from "./index.js";

const document = PdfDocument.create(), page = document.addPage([8, 8]);
dictSet(page.pageDict, "Resources", cosDict({ ExtGState: cosDict({
  Half: cosDict({ ca: cosNumber(0.5) }), Quarter: cosDict({ ca: cosNumber(0.25) }),
}) }));
page.setRawContentStream("q /Half gs 1 0 0 rg 1 1 3 2 re f Q q /Quarter gs 0 0 1 rg 5 4 2 3 re f Q");
const input = document.save();
const expected = Uint8Array.from({ length: 8 * 8 * 4 }, (_, at) => {
  const channel = at % 4, x = Math.floor(at / 4) % 8, y = 7 - Math.floor(at / 32);
  return x >= 1 && x < 4 && y >= 1 && y < 3 ? [255, 0, 0, 128][channel]!
    : x >= 5 && x < 7 && y >= 4 && y < 7 ? [0, 0, 255, 64][channel]! : 0;
});

for (const compression of ["none", "packbits", "deflate", "lzw"] as const) {
  it.each(["retained", "async", "sync"])(`preserves TIFF transparency with ${compression} (%s)`, async route => {
    for (const gray of [false, true]) {
      const argv = ["-tiff", "-transp", ...(gray ? ["-gray"] : []), "-tiffcompression", compression, "-r", "72", "-singlefile", "in.pdf", "out"];
      let output: Uint8Array;
      if (route === "retained") {
        const fs = createMemoryFuseFileSystem();
        await writeFuseFile(fs, "/in.pdf", input);
        const argumentValues = createCommandArguments(argv);
        let live = 0, peak = 0;
        const result = await createPdftocairoCommand().execute({
          command: "pdftocairo", args: argumentValues.args, argumentValues, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
          signal: new AbortController().signal, stdin: (async function* () {})(),
          stdout: { async write() { throw new Error("Unexpected stdout"); } },
          stderr: { async write() { throw new Error("Unexpected stderr"); } },
          memoryBudget: { reserve(bytes) {
            expect(Number.isSafeInteger(bytes) && bytes >= 0).toBe(true);
            if (live + bytes > 8 * 1024 * 1024) throw new Error("memory limit");
            live += bytes; peak = Math.max(peak, live);
            return () => { live -= bytes; };
          } },
        });
        expect(result.exitCode).toBe(0);
        expect(live).toBe(0); expect(peak).toBeGreaterThan(0);
        expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
        output = await readFuseFile(fs, "/out.tif");
      } else {
        const files = new Map([["in.pdf", input]]);
        const run = route === "sync" ? runPdftocairoCliSync : runPdftocairoCli;
        expect((await run(argv, files)).exitCode).toBe(0);
        output = files.get("out.tif")!;
      }
      const view = new DataView(output.buffer, output.byteOffset, output.byteLength);
      const ifd = view.getUint32(4, true), tags = new Map<number, number>();
      for (let i = 0; i < view.getUint16(ifd, true); i++) {
        const at = ifd + 2 + i * 12;
        tags.set(view.getUint16(at, true), view.getUint32(at + 8, true));
      }
      expect([tags.get(256), tags.get(257), tags.get(262), tags.get(277), tags.get(338)]).toEqual([8, 8, 2, 4, 2]);
      expect(Array.from({ length: 4 }, (_, i) => view.getUint16(tags.get(258)! + i * 2, true))).toEqual([8, 8, 8, 8]);
      for (const tag of [282, 283]) expect(view.getUint32(tags.get(tag)!, true) / view.getUint32(tags.get(tag)! + 4, true)).toBe(72);
      expect(tags.get(296)).toBe(2);
      const strip = output.subarray(tags.get(273)!, tags.get(273)! + tags.get(279)!);
      const pixels = compression === "deflate" ? decodeFlate(strip) : compression === "lzw" ? decodeLzw(strip)
        : compression === "packbits" ? decodeRunLength(strip) : strip;
      expect(pixels).toEqual(expected);
    }
  });
}

it("keeps the independent opacity oracle for transparent PNG", async () => {
  const files = new Map([["in.pdf", input]]);
  expect((await runPdftocairoCli(["-png", "-transp", "-singlefile", "-r", "72", "in.pdf", "out"], files)).exitCode).toBe(0);
  expect(decodePng(files.get("out.png")!).data).toEqual(expected);
});

it.each(["memory", "cancel", "quota"])("preserves the existing TIFF and releases storage after %s failure", async mode => {
  const fs = createMemoryFuseFileSystem(), sentinel = new TextEncoder().encode("keep existing output");
  await writeFuseFile(fs, "/in.pdf", input);
  await writeFuseFile(fs, "/out.tif", sentinel);
  const destination = createQuotaFuseFileSystem(fs, { maxBytes: 1 });
  const controller = new AbortController(), reason = new Error("cancel TIFF publication");
  const handles = new Set<FuseFileHandle>();
  let published = 0, live = 0;
  const guarded = new Proxy(fs, { get(target, key) {
    if (key === "createAnonymous") return async (...args: Parameters<NonNullable<FuseFileSystem["createAnonymous"]>>) => {
      const entry = await target.createAnonymous!(...args); handles.add(entry.fh); return entry;
    };
    if (key === "release") return async (...args: Parameters<FuseFileSystem["release"]>) => {
      await target.release(...args); handles.delete(args[1]);
    };
    if (key === "publish") return async (...args: Parameters<NonNullable<FuseFileSystem["publish"]>>) => {
      published++;
      if (mode === "quota") return destination.publish!(...args);
      const source = args[2];
      args[2] = (async function* () { for await (const bytes of source) { yield bytes; controller.abort(reason); controller.signal.throwIfAborted(); } })();
      return target.publish!(...args);
    };
    const value = Reflect.get(target, key); return typeof value === "function" ? value.bind(target) : value;
  } });
  const argumentValues = createCommandArguments(["-tiff", "-transp", "-tiffcompression", "deflate", "-singlefile", "-r", "72", "in.pdf", "out"]);
  const result = createPdftocairoCommand().execute({
    command: "pdftocairo", args: argumentValues.args, argumentValues, cwd: "/", env: { TMPDIR: "/scratch" }, fs: guarded,
    signal: controller.signal, stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} },
    memoryBudget: { reserve(bytes) {
      if (live + bytes > (mode === "memory" ? 1024 * 1024 : 8 * 1024 * 1024)) throw new Error("shared memory limit");
      live += bytes; return () => { live -= bytes; };
    } },
  });
  if (mode === "quota") expect((await result).exitCode).toBe(1);
  else if (mode === "cancel") await expect(result).rejects.toBe(reason);
  else await expect(result).rejects.toThrow("shared memory limit");
  if (mode !== "memory") expect(published).toBe(1);
  expect(await readFuseFile(fs, "/out.tif")).toEqual(sentinel);
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  expect(handles.size).toBe(0); expect(live).toBe(0);
});
