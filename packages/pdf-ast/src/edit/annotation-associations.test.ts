import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, PdfFileSource, PdfRetainedDocument, createRetainedPageCopy, cosArray, cosDict, cosName, cosNumber, cosString, decodePdfString, dictGet, dictSet } from "../index.js";

for (const mode of ["buffered", "retained"]) for (const owner of [false, true]) for (const reversed of [false, true]) {
  it(`keeps popup and reply associations within each page copy (${mode}, P=${owner}, reversed=${reversed})`, async () => {
    const input = PdfDocument.create(), page = input.addPage([100, 100]);
    const annotations = ["note", "popup", "reply", "second reply", "link"].map(name => input.cos.allocateObject(cosDict({
      Type: cosName("Annot"), Subtype: cosName(name === "popup" ? "Popup" : name === "link" ? "Link" : "Text"),
      NM: cosString(name), Rect: cosArray([10, 10, 30, 30].map(value => cosNumber(value))), ...(owner ? { P: page.ref } : {}),
    })));
    const [note, popup, reply, secondReply, link] = annotations;
    dictSet(input.cos.resolveDict(note)!, "Popup", popup!);
    dictSet(input.cos.resolveDict(popup)!, "Parent", note!);
    for (const ref of [reply, secondReply]) dictSet(input.cos.resolveDict(ref)!, "IRT", note!);
    dictSet(input.cos.resolveDict(link)!, "Dest", cosArray([page.ref, cosName("Fit")]));
    dictSet(input.cos.resolveDict(link)!, "A", cosDict({ S: cosName("GoTo"), D: cosArray([page.ref, cosName("Fit")]) }));
    dictSet(page.dict, "Annots", cosArray(reversed ? [...annotations].reverse() : annotations));
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/scratch");
    const storage = { fs, directory: "/scratch" };
    async function copy(bytes: Uint8Array, indices: number[]) {
      if (mode === "buffered") {
        const output = PdfDocument.create(); output.copyPagesFrom(PdfDocument.load(bytes), indices); return output.save();
      }
      await writeFuseFile(fs, "/input.pdf", bytes);
      const source = await PdfFileSource.open(fs, "/input.pdf");
      const retained = await PdfRetainedDocument.open(source, storage);
      try {
        const result = await createRetainedPageCopy([{ document: retained, indices }], storage);
        try {
          const chunks = []; for await (const chunk of result.chunks()) chunks.push(chunk);
          return new Uint8Array(Buffer.concat(chunks));
        } finally { await result.close(); }
      } finally { await retained.close(); await source.close(); }
    }
    function verify(bytes: Uint8Array, count: number, navigation: boolean) {
      const output = PdfDocument.load(bytes), identities = new Set<number>();
      expect(output.pageCount).toBe(count);
      for (const page of output.getPages()) {
        const refs = output.cos.resolveArray(dictGet(page.dict, "Annots"))!.items;
        expect(refs).toHaveLength(5);
        const byName = new Map(refs.map(ref => {
          expect(ref.kind).toBe("ref");
          if (ref.kind === "ref") { expect(identities.has(ref.objectNumber)).toBe(false); identities.add(ref.objectNumber); }
          const dict = output.cos.resolveDict(ref)!, name = dictGet(dict, "NM")!;
          expect(name.kind).toBe("string");
          if (owner) expect(dictGet(dict, "P")).toMatchObject({ kind: "ref", objectNumber: page.ref.objectNumber });
          else expect(dictGet(dict, "P")).toBeUndefined();
          return [name.kind === "string" ? decodePdfString(name) : "", ref];
        }));
        for (const [from, key, to] of [["note", "Popup", "popup"], ["popup", "Parent", "note"], ["reply", "IRT", "note"], ["second reply", "IRT", "note"]] as const) {
          const target = byName.get(to)!;
          expect(target.kind).toBe("ref");
          if (target.kind === "ref") expect(dictGet(output.cos.resolveDict(byName.get(from))!, key)).toMatchObject({
            kind: "ref", objectNumber: target.objectNumber, generationNumber: target.generationNumber,
          });
        }
        const link = output.cos.resolveDict(byName.get("link"))!;
        const action = output.cos.resolveDict(dictGet(link, "A"))!;
        for (const destination of [dictGet(link, "Dest"), dictGet(action, "D")]) {
          expect(output.cos.resolveArray(destination)!.items[0]).toMatchObject(navigation
            ? { kind: "ref", objectNumber: output.getPage(0).ref.objectNumber } : { kind: "null" });
        }
      }
    }
    try {
      const original = input.save();
      verify(await copy(original, [0]), 1, true);
      const duplicate = await copy(original, [0, 0, 0]);
      verify(duplicate, 3, true);
      verify(await copy(duplicate, [1]), 1, false);
      expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    } finally { await fs.destroy(); }
  });
}
