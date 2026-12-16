import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument } from "../document.js";
import { PdfFileSource } from "../source.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { cosArray, cosDict, cosName, cosNumber, cosStream, cosString, dictGet, dictSet } from "../ast.js";
import { createRetainedPageCopy } from "./retained-page-copy.js";
import type { PdfOutputIntentWarning } from "./merge-output-intents.js";

for (const mode of ["buffered", "retained"]) it(`${mode} keeps common output intents and their first-source profile`, async () => {
  const inputs = [["print", "proof"], ["other", "print"]].map((ids, index) => {
    const document = PdfDocument.create(); document.addPage([100 + index, 200]);
    const intents = ids.map(id => document.cos.allocateObject(cosDict({ Type: cosName("OutputIntent"), S: cosName("GTS_PDFX"),
      OutputConditionIdentifier: document.cos.allocateObject(cosString(id)), DestOutputProfile: document.cos.allocateObject(cosStream(new Uint8Array([index, 2, 3]), { dict: cosDict({ N: cosNumber(3) }) })) })));
    dictSet(document.cos.resolveDict(document.cos.rootRef)!, "OutputIntents", document.cos.allocateObject(cosArray(intents)));
    return document;
  });
  const warnings: PdfOutputIntentWarning[] = [], options = { includeOutputIntents: true, outputIntentWarning: (warning: PdfOutputIntentWarning) => { warnings.push(warning); } };
  let output: PdfDocument;
  if (mode === "buffered") {
    output = PdfDocument.create();
    for (const input of inputs) for (const step of output.copyPagesFromSteps(input, [0], options)) void step;
  } else {
    const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
    const storage = { fs, directory: "/scratch" };
    async function* sources() {
      for (const [index, input] of inputs.entries()) {
        await writeFuseFile(fs, `/input${index}`, input.save());
        const source = await PdfFileSource.open(fs, `/input${index}`);
        const document = await PdfRetainedDocument.open(source, storage);
        try { yield { document, indices: [0] }; } finally { await document.close(); await source.close(); }
      }
    }
    try {
      const copy = await createRetainedPageCopy(sources(), storage, options);
      try {
        const chunks = []; for await (const chunk of copy.chunks()) chunks.push(chunk);
        output = PdfDocument.load(new Uint8Array(Buffer.concat(chunks)));
      } finally { await copy.close(); }
      expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    } finally { await fs.destroy(); }
  }
  expect(warnings).toEqual([{ kind: "missing", identifier: new TextEncoder().encode("proof") }]);
  const intents = output.cos.resolveArray(dictGet(output.cos.resolveDict(output.cos.rootRef)!, "OutputIntents"))!;
  expect(intents.items).toHaveLength(1);
  const intent = output.cos.resolveDict(intents.items[0])!;
  expect(output.cos.resolve(dictGet(intent, "OutputConditionIdentifier"))).toMatchObject({ kind: "string", bytes: new TextEncoder().encode("print") });
  const profile = output.cos.resolve(dictGet(intent, "DestOutputProfile"))!;
  expect(profile.kind).toBe("stream");
  if (profile.kind === "stream") expect(output.cos.decodeStream(profile)).toEqual(new Uint8Array([0, 2, 3]));
  expect(output.getPages().map(page => page.getSize())).toEqual([{ width: 100, height: 200 }, { width: 101, height: 200 }]);
});
