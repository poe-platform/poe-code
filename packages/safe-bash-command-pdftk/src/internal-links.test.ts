import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, dictGet, dictSet } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftkCommand } from "./index.js";

it.each([
  { operation: "cat", ranges: ["A1-4"], pages: ["A1", "A2", "A3", "A4"] },
  { operation: "cat", ranges: ["A2-4"], pages: ["A2", "A3", "A4"] },
  { operation: "cat", ranges: ["A1-3"], pages: ["A1", "A2", "A3"] },
  { operation: "cat", ranges: ["A4-1"], pages: ["A4", "A3", "A2", "A1"] },
  { operation: "cat", ranges: ["A1", "B1", "A2-4", "B2-4"], pages: ["A1", "B1", "A2", "A3", "A4", "B2", "B3", "B4"] },
  { operation: "shuffle", ranges: ["A1-4", "B1-4"], pages: ["A1", "B1", "A2", "B2", "A3", "B3", "A4", "B4"] },
  { operation: "cat", ranges: ["A1", "A1east", "A2-4"], pages: ["A1", "A1", "A2", "A3", "A4"] },
])("preserves internal destinations for $operation $ranges", async ({ operation, ranges, pages }) => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch");
  for (const name of ["A", "B"]) {
    const doc = PdfDocument.create();
    for (let index = 0; index < 4; index++) doc.addPage().drawText(`${name}${index + 1}`, { x: 20, y: 30 });
    for (let index = 0; index < 4; index++) {
      const destination = cosArray([doc.getPage((index + 1) % 4).ref, cosName("Fit")]);
      const annotation = doc.cos.allocateObject(cosDict({
        Type: cosName("Annot"), Subtype: cosName("Link"), Rect: cosArray([0, 0, 100, 20].map(value => cosNumber(value))),
        ...(index % 2 === 0 ? { Dest: destination } : { A: cosDict({ S: cosName("GoTo"), D: destination }) }),
      }));
      dictSet(doc.getPage(index).dict, "Annots", cosArray([annotation]));
    }
    await writeFuseFile(fs, `/${name}.pdf`, doc.save());
  }
  const args = createCommandArguments(["A=A.pdf", "B=B.pdf", operation, ...ranges, "output", "out.pdf"]);
  let stderr = "";
  const result = await createPdftkCommand().execute({ command: "pdftk", args: args.args, argumentValues: args, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
    signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
  expect(result.exitCode, stderr).toBe(0);
  const output = PdfDocument.load(await readFuseFile(fs, "/out.pdf"));
  expect(output.getPages().map(page => page.extractText())).toEqual(pages);
  for (let index = 0; index < pages.length; index++) {
    const name = pages[index]!, target = `${name[0]}${Number(name[1]) % 4 + 1}`, destinationIndex = pages.indexOf(target);
    const annotations = output.cos.resolveArray(dictGet(output.getPage(index).dict, "Annots"))!;
    const annotation = output.cos.resolveDict(annotations.items[0])!;
    const action = output.cos.resolveDict(dictGet(annotation, "A"));
    const destination = output.cos.resolveArray(action ? dictGet(action, "D") : dictGet(annotation, "Dest"))!;
    expect(destination.items[0], `${name} -> ${target}`).toMatchObject(destinationIndex < 0 ? { kind: "null" } : { kind: "ref", objectNumber: output.getPage(destinationIndex).ref.objectNumber, generationNumber: 0 });
    expect(destination.items[1]).toMatchObject({ kind: "name", decoded: "Fit" });
  }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});
