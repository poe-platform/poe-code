import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { findPackageJSON } from "node:module";
import { dirname, join } from "node:path";
import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, PdfMemoryBudget, cosArray, cosDict, cosName, cosNumber, cosString, decodePdfString, dictSet, dictGet } from "../packages/pdf-ast/src/index.js";

const dependency = findPackageJSON("@poe-code/pdf-ast", new URL("../packages/safe-bash-command-pdftk/src/index.ts", import.meta.url))!;
vi.doMock(join(dirname(dependency), "dist/index.js"), () => import("../packages/pdf-ast/src/index.js"));
const { createPdftkCommand, runPdftkCli } = await import("../packages/safe-bash-command-pdftk/src/index.js");
const input = new Uint8Array(readFileSync(new URL("../packages/pdf-ast/src/fixtures/shared-image-eight-pages.pdf", import.meta.url)));

const sharingCases = [
  { name: "eight pages", input, order: [1, 2, 3, 4, 5, 6, 7, 8] },
  { name: "repeated pages", input, order: [8, 2, 1, 8, 1] },
  ...["direct", "indirect"].map(length => ({
    name: `${length} image Length`,
    input: new Uint8Array(readFileSync(new URL(`../packages/pdf-ast/src/fixtures/shared-image-length/${length}.pdf`, import.meta.url))),
    order: [1, 2],
  })),
];
for (const route of ["retained", "buffered"]) for (const { name, input, order } of sharingCases) {
  it(`${route} preserves shared image payloads for ${name}`, async () => {
    const memoryBudget = new PdfMemoryBudget(64 * 1024 * 1024);
    const args = ["input.pdf", "cat", ...(order.length === 8 ? ["1-8"] : order.map(String)), "output", "copied.pdf"];
    let output: Uint8Array;
    if (route === "retained") {
      const fs = createMemoryFuseFileSystem();
      try {
        await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input.pdf", input);
        let stderr = "";
        const result = await createPdftkCommand().execute({ command: "pdftk", args, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
          memoryBudget, signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
        expect(result.exitCode, stderr).toBe(0);
        output = await readFuseFile(fs, "/copied.pdf");
        expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
      } finally { await fs.destroy(); }
    } else {
      const files = new Map([["input.pdf", input]]);
      const result = await runPdftkCli(args, files, undefined, { memoryBudget });
      expect(result.exitCode, result.stderr).toBe(0); output = files.get("copied.pdf")!;
    }
    expect(memoryBudget.liveBytes).toBe(0);
    const document = PdfDocument.load(output), source = PdfDocument.load(input);
    const images = [...document.cos.objects.values()].filter(object => {
      const subtype = object.value.kind === "stream" ? dictGet(object.value.dict, "Subtype") : undefined;
      return subtype?.kind === "name" && subtype.decoded === "Image";
    });
    expect(images).toHaveLength(1);
    const image = images[0]!.value;
    const originalImage = [...source.cos.objects.values()].find(object => object.value.kind === "stream" && dictGet(object.value.dict, "Subtype")?.kind === "name")!.value;
    if (image.kind !== "stream" || originalImage.kind !== "stream") throw new Error("Missing image stream");
    expect(image.rawBytes).toEqual(originalImage.rawBytes);
    for (const key of ["Width", "Height", "BitsPerComponent"]) {
      const expected = dictGet(originalImage.dict, key);
      expect(expected?.kind).toBe("number");
      if (expected?.kind === "number") expect(dictGet(image.dict, key)).toMatchObject({ kind: "number", value: expected.value });
    }
    expect(dictGet(image.dict, "ColorSpace")).toMatchObject({ kind: "name", decoded: "DeviceRGB" });
    expect(new Set(document.getPages().map(page => page.ref.objectNumber)).size).toBe(order.length);
    expect(output.length).toBeLessThan(input.length + 16_384);
    expect(document.pageCount).toBe(order.length);
    for (const [index, page] of order.entries()) {
      const actual = document.getPage(index).renderToBitmap({ dpi: 18 }), expected = source.getPage(page - 1).renderToBitmap({ dpi: 18 });
      expect([actual.width, actual.height]).toEqual([expected.width, expected.height]);
      expect(createHash("sha256").update(actual.data).digest("hex")).toBe(createHash("sha256").update(expected.data).digest("hex"));
    }
  });
}

for (const mode of ["forms", "encrypted", "indirect", "nested-length", "SMask", "Mask", "OC", "inputs"]) it(`shares images without sharing ${mode} identities`, async () => {
  const source = PdfDocument.load(input);
  const first = source.getPage(0), second = source.getPage(1);
  const widget = source.cos.allocateObject(cosDict({ Subtype: cosName("Widget"), FT: cosName("Tx"), T: cosString("answer"), V: cosString("original"), P: first.ref, Rect: cosArray([0, 0, 20, 20].map(value => cosNumber(value))) }));
  dictSet(first.pageDict, "Annots", cosArray([widget, source.cos.allocateObject(cosDict({ Subtype: cosName("Link"), Dest: cosArray([second.ref, cosName("Fit")]) }))]));
  dictSet(source.cos.resolveDict(source.cos.rootRef)!, "AcroForm", cosDict({ Fields: cosArray([widget]) }));
  const dependent = ["indirect", "nested-length", "SMask", "Mask", "OC"].includes(mode);
  if (dependent) for (const object of source.cos.objects.values()) {
    if (object.value.kind === "stream" && dictGet(object.value.dict, "Subtype")?.kind === "name") {
      const reference = source.cos.allocateObject(cosName("DeviceRGB"));
      dictSet(object.value.dict, mode === "indirect" ? "ColorSpace" : mode === "nested-length" ? "DecodeParms" : mode,
        mode === "nested-length" ? cosDict({ Length: reference }) : reference);
      break;
    }
  }
  const bytes = source.save(mode === "encrypted" ? { encrypt: { userPassword: "reader", ownerPassword: "owner" } } : {});
  const fs = createMemoryFuseFileSystem(), memoryBudget = new PdfMemoryBudget(64 * 1024 * 1024);
  try {
    await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/a.pdf", bytes); await writeFuseFile(fs, "/b.pdf", bytes);
    const args = ["A=a.pdf", ...(mode === "inputs" ? ["B=b.pdf"] : []), ...(mode === "encrypted" ? ["input_pw", "A=reader"] : []), "cat", "A1", ...(mode === "inputs" ? ["B1"] : []), "A2", "A1", "output", "out.pdf"];
    let stderr = "";
    const result = await createPdftkCommand().execute({ command: "pdftk", args, cwd: "/", env: { TMPDIR: "/scratch" }, fs, memoryBudget,
      signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
    expect(result.exitCode, stderr).toBe(0);
    const output = PdfDocument.load(await readFuseFile(fs, "/out.pdf"));
    const imageReferences = output.getPages().map(page => output.cos.resolve(output.cos.resolveDict(dictGet(page.getResourcesDict(), "XObject"))!.entries[0]!.value));
    if (dependent) expect(imageReferences[0]).not.toBe(imageReferences.at(-1));
    else expect(imageReferences[0]).toBe(imageReferences.at(-1));
    if (mode === "inputs") expect(imageReferences[0]).not.toBe(imageReferences[1]);
    const annotations = [output.getPage(0), output.getPages().at(-1)!].map(page => output.cos.resolveArray(dictGet(page.pageDict, "Annots"))!);
    expect(output.cos.resolve(annotations[0]!.items[0])).not.toBe(output.cos.resolve(annotations[1]!.items[0]));
    const original = output.cos.resolveDict(annotations[0]!.items[0])!, duplicate = output.cos.resolveDict(annotations[1]!.items[0])!;
    dictSet(original, "V", cosString("changed"));
    const value = dictGet(duplicate, "V");
    expect(value?.kind === "string" && decodePdfString(value)).toBe("original");
    for (const annots of annotations) {
      const link = output.cos.resolveDict(annots.items[1])!;
      expect(output.cos.resolveArray(dictGet(link, "Dest"))!.items[0]).toMatchObject({ kind: "ref", objectNumber: output.getPage(mode === "inputs" ? 2 : 1).ref.objectNumber, generationNumber: 0 });
    }
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    expect(memoryBudget.liveBytes).toBe(0);
  } finally { await fs.destroy(); }
});
