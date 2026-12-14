import type { FuseFileSystem } from "@poe-code/safe-fs/contracts";
import assert from "node:assert/strict";
import { it, vi } from "vitest";
import { findPackageJSON } from "node:module";
import { dirname, join } from "node:path";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosStream, cosString, decodePdfString, decodePng, decodeStreamObject, dictDelete, dictGet, dictSet, serializeCosDocument, type PdfCosNode } from "../packages/pdf-ast/src/index.js";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
// Exercise the current producer before advancing the consumer's published pin.
const dependency = findPackageJSON("@poe-code/pdf-ast", new URL("../packages/safe-bash-command-qpdf/src/index.ts", import.meta.url))!;
vi.doMock(join(dirname(dependency), "dist/index.js"), () => import("../packages/pdf-ast/src/index.js"));
const { createQpdfCommand, runQpdfCli } = await import("../packages/safe-bash-command-qpdf/src/index.js");

const points = [30, 40, 65, 80, 110, 45, 100, 50];
// Recorded coordinates, independent of the implementation's affine calculation.
const rotated = [points, [40, 170, 80, 135, 45, 90, 50, 100], [170, 200, 135, 160, 90, 195, 100, 190], [200, 30, 160, 65, 195, 110, 190, 100]];
const offsetRotated = [points, [40, 230, 80, 195, 45, 150, 50, 160], [230, 240, 195, 200, 150, 235, 160, 230], [240, 30, 200, 65, 235, 110, 230, 100]];
const shifts = [[0, 0], [60, 90], [150, 70], [130, -60]];
const offsetShifts = [[0, 0], [60, 150], [210, 110], [170, -60]];

for (const retained of [false, true]) for (const indirect of [false, true]) for (const offset of [false, true]) for (const noRotate of [false, true]) for (const [index, rotation] of [0, 90, 180, 270].entries()) {
  it(`transforms annotation geometry (${rotation}, retained=${retained}, indirect=${indirect}, inherited-offset=${offset}, NoRotate=${noRotate})`, async () => {
    const document = PdfDocument.create(), page = document.addPage([200, 240]), other = document.addPage([200, 240]);
    const ref = (node: PdfCosNode) => indirect ? document.cos.allocateObject(node) : node;
    const array = (values: number[]) => ref(cosArray(values.map(value => ref(cosNumber(value)))));
    page.setRotation(rotation as 0 | 90 | 180 | 270);
    if (offset) {
      const parent = document.cos.resolveDict(dictGet(page.dict, "Parent"))!;
      dictSet(parent, "Rotate", cosNumber(rotation));
      dictSet(parent, "MediaBox", array([30, 20, 230, 260]));
      dictDelete(page.dict, "Rotate"); dictDelete(page.dict, "MediaBox");
      other.setRotation(0);
    }
    const geometry = [ref(cosArray([array(points.slice(0, 6)), array(points.slice(4))])), array(points), array(points.slice(0, 4)), array(points.slice(0, 6))];
    const keys = ["InkList", "QuadPoints", "L", "Vertices"];
    const subtypes = ["Ink", "Highlight", "Line", "Polygon"];
    for (const target of [page, other]) {
      dictSet(target.dict, "Annots", ref(cosArray(keys.map((key, i) => ref(cosDict({
        Type: cosName("Annot"), Subtype: cosName(subtypes[i]!), Rect: array([25, 35, 115, 85]),
        F: ref(cosNumber(noRotate ? 20 : 4)), Contents: cosString("preserved note"), C: array([1, 0, 0]),
        [key]: geometry[i]!,
      }))))));
    }
    const input = document.save(), args = ["in.pdf", "--flatten-rotation", "out.pdf"];
    let output: Uint8Array;
    if (retained) {
      const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
      const errors: Uint8Array[] = [];
      const result = await createQpdfCommand().execute({ command: "qpdf", args,
        cwd: "/", env: { TMPDIR: "/scratch" }, fs, signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write() {} }, stderr: { async write(bytes: Uint8Array) { errors.push(bytes); } } });
      assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
      output = await readFuseFile(fs, "/out.pdf");
      assert.deepEqual(await readFuseFile(fs, "/in.pdf"), input);
      assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
    } else {
      const files = new Map([["in.pdf", input]]), result = await runQpdfCli(args, files);
      assert.equal(result.exitCode, 0, result.stderr); output = files.get("out.pdf")!;
    }
    const result = PdfDocument.load(output), cos = result.cos;
    function values(node: PdfCosNode | undefined): unknown {
      const value = cos.resolve(node);
      if (value?.kind === "array") return value.items.map(values);
      assert.equal(value?.kind, "number"); return value?.kind === "number" ? value.value : undefined;
    }
    const shift = (offset ? offsetShifts : shifts)[index]!;
    const expected = noRotate ? points.map((value, i) => value + shift[i % 2]!) : (offset ? offsetRotated : rotated)[index]!;
    for (const [i, target] of result.getPages().entries()) {
      assert.equal(target.getRotation(), 0);
      const p = i === 0 ? expected : points;
      const expectedGeometry = [[p.slice(0, 6), p.slice(4)], p, p.slice(0, 4), p.slice(0, 6)];
      for (const [j, annotation] of cos.resolveArray(dictGet(target.dict, "Annots"))!.items.entries()) {
        const dict = cos.resolveDict(annotation)!;
        assert.deepEqual(values(dictGet(dict, keys[j]!)), expectedGeometry[j]);
        assert.deepEqual(values(dictGet(dict, "C")), [1, 0, 0]);
        const contents = dictGet(dict, "Contents");
        assert.equal(contents?.kind === "string" && decodePdfString(contents), "preserved note");
        assert.equal(dictGet(dict, "AP"), undefined);
      }
    }
  });
}

for (const rotation of [0, 90, 180, 270] as const) it(`preserves rendered ink at ${rotation} degrees`, async () => {
  const doc = PdfDocument.create(), page = doc.addPage([200, 240]);
  const array = (values: number[]) => cosArray(values.map(value => cosNumber(value)));
  page.setRotation(rotation);
  dictSet(page.dict, "Annots", cosArray([cosDict({ Type: cosName("Annot"), Subtype: cosName("Ink"), Rect: array([25, 35, 115, 85]), F: cosNumber(4), C: array([1, 0, 0]), BS: cosDict({ W: cosNumber(3) }), InkList: cosArray([array(points.slice(0, 6))]) })]));
  const input = doc.save(), files = new Map([["in.pdf", input]]);
  const result = await runQpdfCli(["in.pdf", "--flatten-rotation", "out.pdf"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const before = decodePng(PdfDocument.load(input).renderPageToPng(0)), after = decodePng(PdfDocument.load(files.get("out.pdf")!).renderPageToPng(0));
  assert.deepEqual([after.width, after.height], [before.width, before.height]);
  let difference = 0, colored = 0;
  for (let i = 0; i < before.data.length; i++) { difference += Math.abs(before.data[i]! - after.data[i]!); if (before.data[i] !== 255) colored++; }
  assert.ok(colored > 100, "the original ink must be visible");
  // The independent MuPDF render is pixel-identical. This renderer rounds up
  // to four edge channels differently when the rotation moves into geometry.
  assert.ok(difference <= 64, `ink changed by ${difference} channel levels`);
});

for (const retained of [false, true]) for (const noRotate of [false, true]) it(`keeps geometry and existing appearances independent (retained=${retained}, NoRotate=${noRotate})`, async () => {
  const doc = PdfDocument.create(), page = doc.addPage([200, 240]); page.setRotation(90);
  const array = (values: number[]) => cosArray(values.map(value => cosNumber(value)));
  const paint = new TextEncoder().encode("1 0 0 RG 30 40 m 65 80 l 110 45 l S\n");
  const appearance = doc.cos.allocateObject(cosStream(cosDict({ Type: cosName("XObject"), Subtype: cosName("Form"), BBox: array([25, 35, 115, 85]), Matrix: array([2, 0.5, 0.25, 3, 7, 11]) }), paint));
  dictSet(page.dict, "Annots", cosArray([cosDict({ Type: cosName("Annot"), Subtype: cosName("Ink"), Rect: array([25, 35, 115, 85]), F: cosNumber(noRotate ? 20 : 4), InkList: cosArray([array(points.slice(0, 6))]), AP: cosDict({ N: appearance }) })]));
  const files = new Map([["in.pdf", doc.save()]]), args = ["in.pdf", "--flatten-rotation", "out.pdf"];
  let output: Uint8Array;
  if (retained) {
    const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/in.pdf", files.get("in.pdf")!);
    const result = await createQpdfCommand().execute({ command: "qpdf", args, cwd: "/", env: {}, fs, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write(bytes) { assert.fail(Buffer.from(bytes).toString()); } } });
    assert.equal(result.exitCode, 0); output = await readFuseFile(fs, "/out.pdf");
  } else { assert.equal((await runQpdfCli(args, files)).exitCode, 0); output = files.get("out.pdf")!; }
  const saved = PdfDocument.load(output), cos = saved.cos;
  const annotation = cos.resolveDict(cos.resolveArray(dictGet(saved.getPage(0).dict, "Annots"))!.items[0])!;
  const stream = cos.resolve(dictGet(cos.resolveDict(dictGet(annotation, "AP"))!, "N"));
  assert.equal(stream?.kind, "stream"); if (stream?.kind !== "stream") return;
  assert.deepEqual(decodeStreamObject(stream), paint);
  assert.deepEqual(cos.resolveArray(dictGet(stream.dict, "Matrix"))!.items.map(item => item.kind === "number" && item.value), noRotate ? [2, 0.5, 0.25, 3, 7, 11] : [0.5, -2, 3, -0.25, 11, 193]);
  assert.deepEqual(cos.resolveArray(cos.resolveArray(dictGet(annotation, "InkList"))!.items[0])!.items.map(item => item.kind === "number" && item.value), noRotate ? [90, 130, 125, 170, 170, 135] : [40, 170, 80, 135, 45, 90]);
});

for (const mode of ["cancel", "write", "output-limit", "memory-limit"]) it(`keeps rotation output atomic after ${mode}`, async () => {
  const doc = PdfDocument.create(), page = doc.addPage([200, 240]); page.setRotation(90);
  const array = (values: number[]) => cosArray(values.map(value => cosNumber(value)));
  dictSet(page.dict, "Annots", cosArray([cosDict({ Subtype: cosName("Ink"), Rect: array([25, 35, 115, 85]), InkList: cosArray([array(points.slice(0, 6))]) })]));
  const parent = doc.cos.resolveDict(dictGet(page.dict, "Parent"))!;
  dictSet(parent, "CropBox", array([20, 30, 170, 190]));
  const input = serializeCosDocument({ rootRef: doc.cos.rootRef, objects: [...doc.cos.objects.values()] });
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
  const original = Uint8Array.of(1, 2, 3); await writeFuseFile(fs, "/out.pdf", original);
  const controller = new AbortController(), reason = new Error("geometry output interrupted"); let injected = false;
  const guarded = new Proxy(fs, { get(owner, key) {
    if (key === "write") return async (...args: Parameters<NonNullable<FuseFileSystem["write"]>>) => {
      if (!injected && (mode === "cancel" || mode === "write") && new TextDecoder().decode(args[3]).includes("40 170")) {
        injected = true; if (mode === "cancel") controller.abort(reason); else throw reason;
      }
      return fs.write!(...args);
    };
    const value = Reflect.get(owner, key); return typeof value === "function" ? value.bind(owner) : value;
  } });
  const command = createQpdfCommand(mode === "output-limit" ? { limits: { maxOutputBytes: 10 } } : mode === "memory-limit" ? { limits: { maxMemoryBytes: 100 } } : {});
  await assert.rejects(async () => command.execute({ command: "qpdf", args: ["in.pdf", "--flatten-rotation", "out.pdf"], cwd: "/", env: { TMPDIR: "/scratch" }, fs: guarded,
    signal: controller.signal, stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} } }), error => mode.endsWith("limit") ? error instanceof Error && error.message.includes("limit") : error === reason);
  assert.equal(injected, mode === "cancel" || mode === "write");
  assert.deepEqual(await readFuseFile(fs, "/out.pdf"), original);
  assert.deepEqual(await readFuseFile(fs, "/in.pdf"), input);
  assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
});
