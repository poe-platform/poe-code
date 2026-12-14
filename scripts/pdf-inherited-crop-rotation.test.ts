import assert from "node:assert/strict";
import { findPackageJSON } from "node:module";
import { dirname, join } from "node:path";
import { it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, dictDelete, dictGet, dictSet, serializeCosDocument, type PdfCosNode } from "../packages/pdf-ast/src/index.js";

// Exercise the producer source before the consumer advances its published pin.
const dependency = findPackageJSON("@poe-code/pdf-ast", new URL("../packages/safe-bash-command-qpdf/src/index.ts", import.meta.url))!;
vi.doMock(join(dirname(dependency), "dist/index.js"), () => import("../packages/pdf-ast/src/index.js"));
const { createQpdfCommand, runQpdfCli } = await import("../packages/safe-bash-command-qpdf/src/index.js");

for (const retained of [false, true]) for (const variant of ["direct", "nested", "offset", "override", "absent"]) for (const [index, rotation] of [0, 90, 180, 270].entries()) {
  it(`preserves inherited crop appearance (${variant}, ${rotation}, retained=${retained})`, async () => {
    const doc = PdfDocument.create(), page = doc.addPage([200, 240]), sibling = doc.addPage([200, 240]);
    const indirect = variant === "nested" || variant === "offset";
    const ref = (node: PdfCosNode) => indirect ? doc.cos.allocateObject(node) : node;
    const array = (values: number[]) => ref(cosArray(values.map(value => ref(cosNumber(value)))));
    const offset = variant === "offset", x = offset ? 30 : 0, y = offset ? 20 : 0;
    const media = [x, y, x + 200, y + 240], crop = [x + 20, y + 30, x + 170, y + 190];
    const parentRef = dictGet(page.dict, "Parent")!, parent = doc.cos.resolveDict(parentRef)!;
    dictSet(parent, "MediaBox", array(media));
    const sharedBox = array(crop);
    if (variant !== "absent") dictSet(parent, "CropBox", sharedBox);
    const catalog = doc.cos.resolveDict(doc.cos.rootRef)!;
    dictSet(catalog, "OriginalCrop", sharedBox);
    if (variant !== "direct") {
      const branch = doc.cos.allocateObject(cosDict({ Type: cosName("Pages"), Parent: parentRef, Count: cosNumber(2), Kids: cosArray([page.ref, sibling.ref]) }));
      dictSet(parent, "Kids", cosArray([branch]));
      dictSet(page.dict, "Parent", branch); dictSet(sibling.dict, "Parent", branch);
      // A nearer ancestor must win over the root's CropBox.
      if (variant === "nested") {
        dictSet(parent, "CropBox", array([0, 0, 200, 240]));
        dictSet(doc.cos.resolveDict(branch)!, "CropBox", sharedBox);
      }
    }
    for (const target of [page, sibling]) {
      dictDelete(target.dict, "MediaBox");
      target.setRawContentStream(`1 0 0 rg ${x} ${y} 100 120 re f\n0 1 0 rg ${x + 100} ${y} 100 120 re f\n0 0 1 rg ${x} ${y + 120} 100 120 re f\n1 1 0 rg ${x + 100} ${y + 120} 100 120 re f\n`);
    }
    if (variant === "nested") { dictSet(parent, "Rotate", ref(cosNumber(rotation))); dictDelete(page.dict, "Rotate"); }
    else dictSet(page.dict, "Rotate", ref(cosNumber(rotation)));
    sibling.setRotation(0);
    if (variant === "override") dictSet(page.dict, "CropBox", array([40, 50, 150, 170]));
    // Avoid PdfDocument.save(), which materializes inheritance and flattens the tree.
    const input = serializeCosDocument({ rootRef: doc.cos.rootRef, objects: [...doc.cos.objects.values()] });
    const before = PdfDocument.load(input);
    assert.equal(dictGet(before.getPage(0).dict, "CropBox") === undefined, variant !== "override");
    const args = ["in.pdf", "--flatten-rotation", "out.pdf"];
    let output: Uint8Array;
    if (retained) {
      const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
      try {
        const errors: Uint8Array[] = [];
        const result = await createQpdfCommand().execute({ command: "qpdf", args, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
          signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write(bytes) { errors.push(bytes); } } });
        assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
        output = await readFuseFile(fs, "/out.pdf");
        assert.deepEqual(await readFuseFile(fs, "/in.pdf"), input);
        assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
      } finally { await fs.destroy(); }
    } else {
      const files = new Map([["in.pdf", input]]), result = await runQpdfCli(args, files);
      assert.equal(result.exitCode, 0, result.stderr); output = files.get("out.pdf")!;
      assert.deepEqual(files.get("in.pdf"), input);
    }
    const after = PdfDocument.load(output), flattened = after.getPage(0);
    // Independent coordinates, including the asymmetric 180-degree regression.
    const expected = variant === "absent" ? [[0, 0, 200, 240], [0, 0, 240, 200], [0, 0, 200, 240], [0, 0, 240, 200]]
      : variant === "override" ? [[40, 50, 150, 170], [50, 50, 170, 160], [50, 70, 160, 190], [70, 40, 190, 150]]
      : offset ? [crop, [50, 60, 210, 210], [60, 70, 210, 230], [70, 50, 230, 200]]
      : [crop, [30, 30, 190, 180], [30, 50, 180, 210], [50, 20, 210, 170]];
    assert.deepEqual(flattened.getCropBox(), expected[index]);
    assert.equal(flattened.getRotation(), 0);
    if (rotation && variant !== "absent") assert.ok(dictGet(flattened.dict, "CropBox"), "materialize the effective box on the page");
    assert.deepEqual(after.getPage(1).getCropBox(), variant === "absent" ? media : crop);
    const savedBox = after.cos.resolveArray(dictGet(after.cos.resolveDict(after.cos.rootRef)!, "OriginalCrop"))!;
    assert.deepEqual(savedBox.items.map(item => { const n = after.cos.resolve(item); return n?.kind === "number" ? n.value : undefined; }), crop);
    for (const pageIndex of [0, 1]) {
      const original = before.getPage(pageIndex).renderToBitmap({ scale: 1, useCropBox: true });
      const rendered = after.getPage(pageIndex).renderToBitmap({ scale: 1, useCropBox: true });
      const box = pageIndex === 0 ? expected[index]! : variant === "absent" ? media : crop;
      assert.deepEqual([rendered.width, rendered.height], [box[2]! - box[0]!, box[3]! - box[1]!]);
      assert.deepEqual([rendered.width, rendered.height], [original.width, original.height]);
      assert.deepEqual(rendered.data, original.data);
    }
  });
}
