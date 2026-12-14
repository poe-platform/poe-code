import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosStream, cosString, decodePdfString, decodeStreamObject, dictGet, dictSet, type PdfCosNode } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts";
import { createQpdfCommand, runQpdfCli } from "./index.js";

const array = (values: number[]) => cosArray(values.map(value => cosNumber(value)));
for (const flags of [4, 20, 28]) for (const existingMatrix of [false, true]) for (const offset of [false, true]) for (const retained of flags === 20 && !existingMatrix && !offset ? [false, true] : [false]) {
  it(`preserves shared widget appearances through rotation (retained=${retained}, flags=${flags}, matrix=${existingMatrix}, offset=${offset})`, async () => {
    const document = PdfDocument.create(), fields = [];
    const paint = new TextEncoder().encode("1 0 0 rg 0 0 60 10 re f\n");
    const stream = document.cos.allocateObject(cosStream(cosDict({ Type: cosName("XObject"), Subtype: cosName("Form"), BBox: array([0, 0, 80, 20]), ...(existingMatrix ? { Matrix: array([2, 0.5, 0.25, 3, 7, 11]) } : {}) }), paint));
    // Share both the AP dictionary and each stream across differently rotated pages.
    const states = document.cos.allocateObject(cosDict({ On: stream, Off: stream }));
    const ap = document.cos.allocateObject(cosDict({ N: stream, R: states, D: states }));
    const rotations = [90, 180, 270, 0] as const;
    for (const rotation of rotations) {
      const page = document.addPage();
      dictSet(page.dict, "MediaBox", array(offset ? [30, 20, 330, 220] : [0, 0, 300, 200]));
      if (offset) dictSet(page.dict, "CropBox", array([40, 30, 310, 210]));
      page.setRotation(rotation);
      page.setRawContentStream("0 0 1 rg 20 30 10 15 re f\n");
      const field = document.cos.allocateObject(cosDict({ Type: cosName("Annot"), Subtype: cosName("Widget"), FT: cosName("Tx"), T: cosString(`field-${rotation}`), V: cosString("Keep me"), Rect: array([150, 70, 230, 90]), AP: ap, F: document.cos.allocateObject(cosNumber(rotation ? flags : 4)) }));
      fields.push(field);
      dictSet(page.dict, "Annots", cosArray([field, cosDict({ Subtype: cosName("Square"), Rect: array([40, 40, 60, 120]), F: cosNumber(4), AP: ap })]));
    }
    dictSet(document.cos.resolveDict(document.cos.rootRef)!, "AcroForm", cosDict({ Fields: cosArray(fields) }));
    const input = document.save(), args = ["in.pdf", "out.pdf", "--flatten-rotation"];
    const files = new Map([["in.pdf", input]]), rewritten = await runQpdfCli(args, files);
    assert.equal(rewritten.exitCode, 0, rewritten.stderr);
    let output = files.get("out.pdf")!;
    if (retained) {
      const fs = createMemoryFuseFileSystem();
      await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
      const carrier = createCommandArguments(args), errors: Uint8Array[] = [];
      const executed = await createQpdfCommand().execute({ command: "qpdf", args: carrier.args, argumentValues: carrier,
        cwd: "/", env: { TMPDIR: "/scratch" }, fs, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write(bytes: Uint8Array) { errors.push(bytes.slice()); } } });
      assert.equal(executed.exitCode, 0, Buffer.concat(errors).toString());
      output = await readFuseFile(fs, "/out.pdf");
      assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
    }
    const result = PdfDocument.load(output), cos = result.cos;
    const numbers = (node: PdfCosNode | undefined) => {
      const value = cos.resolve(node); assert.equal(value?.kind, "array");
      return value?.kind === "array" ? value.items.map(item => { const n = cos.resolve(item); assert.equal(n?.kind, "number"); return n?.kind === "number" ? n.value : NaN; }) : [];
    };
    const form = cos.resolveDict(dictGet(cos.resolveDict(cos.rootRef)!, "AcroForm"))!;
    const savedFields = cos.resolve(dictGet(form, "Fields")); assert.equal(savedFields?.kind, "array");
    assert.equal(savedFields?.kind === "array" && savedFields.items.length, 4);
    for (const [i, rotation] of rotations.entries()) {
      const page = result.getPage(i), annotations = cos.resolve(dictGet(page.dict, "Annots"));
      assert.equal(page.getRotation(), 0); assert.equal(annotations?.kind, "array");
      if (annotations?.kind !== "array") throw new Error("missing fields");
      assert.equal(annotations.items[0]?.kind === "ref" && annotations.items[0].objectNumber, savedFields?.kind === "array" && savedFields.items[i]?.kind === "ref" && savedFields.items[i].objectNumber);
      const field = cos.resolveDict(annotations.items[0])!;
      const savedFlags = cos.resolve(dictGet(field, "F"));
      assert.equal(savedFlags?.kind === "number" && savedFlags.value, rotation ? flags : 4);
      const noRotate = rotation !== 0 && (flags & 16) !== 0;
      const value = dictGet(field, "V"); assert.equal(value?.kind === "string" && decodePdfString(value), "Keep me");
      const appearances = cos.resolveDict(dictGet(field, "AP"))!;
      const x = offset ? 360 : 300, y = offset ? 240 : 200;
      // NoRotate maps the upper-left anchor and retains the upright 80 x 20 extent.
      const rect = noRotate
        ? rotation === 90 ? [90, x - 170, 170, x - 150] : rotation === 180 ? [x - 150, y - 110, x - 70, y - 90] : [y - 90, 130, y - 10, 150]
        : rotation === 90 ? [70, x - 230, 90, x - 150] : rotation === 180 ? [x - 230, y - 90, x - 150, y - 70] : rotation === 270 ? [y - 90, 150, y - 70, 230] : [150, 70, 230, 90];
      assert.deepEqual(numbers(dictGet(field, "Rect")), rect);
      // Recorded affine results: existing form matrix followed by page rotation.
      const expected = noRotate ? existingMatrix ? [2, 0.5, 0.25, 3, 7, 11] : undefined : existingMatrix
        ? rotation === 90 ? [0.5, -2, 3, -0.25, 11, x - 7] : rotation === 180 ? [-2, -0.5, -0.25, -3, x - 7, y - 11] : rotation === 270 ? [-0.5, 2, -3, 0.25, y - 11, 7] : [2, 0.5, 0.25, 3, 7, 11]
        : rotation === 90 ? [0, -1, 1, 0, 0, x] : rotation === 180 ? [-1, 0, 0, -1, x, y] : rotation === 270 ? [0, 1, -1, 0, y, 0] : undefined;
      if (noRotate) {
        const unrotated = cos.resolveDict(cos.resolveArray(dictGet(result.getPage(3).dict, "Annots"))!.items[0])!;
        assert.equal(cos.resolveDict(dictGet(field, "AP")), cos.resolveDict(dictGet(unrotated, "AP")), "NoRotate keeps the original shared appearance dictionary");
        const ordinary = cos.resolveDict(annotations.items[1])!;
        assert.notEqual(cos.resolveDict(dictGet(ordinary, "AP")), appearances, "ordinary annotations get their own rotated appearances");
      }
      for (const key of ["N", "R", "D"]) {
        const entry = cos.resolve(dictGet(appearances, key));
        const refs = entry?.kind === "dict" ? entry.entries.map(entry => entry.value) : [dictGet(appearances, key)];
        for (const ref of refs) {
          const appearance = cos.resolve(ref); assert.equal(appearance?.kind, "stream");
          if (appearance?.kind !== "stream") throw new Error("missing appearance");
          if (expected) assert.deepEqual(numbers(dictGet(appearance.dict, "Matrix")), expected);
          else assert.equal(dictGet(appearance.dict, "Matrix"), undefined);
          assert.deepEqual(numbers(dictGet(appearance.dict, "BBox")), [0, 0, 80, 20]);
          assert.deepEqual(decodeStreamObject(appearance), paint);
        }
      }
      assert.ok(new TextDecoder().decode(page.getRawContentStream()).includes("0 0 1 rg 20 30 10 15 re f"));
    }
  });
}
