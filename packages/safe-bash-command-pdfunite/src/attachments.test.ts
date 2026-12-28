import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosStream, cosString, dictGet, dictSet, decodePdfString, type PdfCosNode } from "@poe-code/pdf-ast";
import { createPdfuniteCommand, runPdfuniteCli } from "./index.js";

function fixture(name: string, metadata: "direct" | "indirect" | "absent", filenames: Record<string, string | null>) {
  const document = PdfDocument.create(); document.addPage(); document.setTitle("Document info is omitted");
  const value = (node: PdfCosNode) => metadata === "indirect" ? document.cos.allocateObject(node) : node;
  const stream = cosStream(new TextEncoder().encode(name), { compress: true, dict: cosDict({ Type: cosName("EmbeddedFile") }) });
  const spec = cosDict({ Type: cosName("Filespec"), EF: cosDict({ F: document.cos.allocateObject(stream) }) });
  for (const [field, filename] of Object.entries(filenames)) dictSet(spec, field, value(filename === null ? { kind: "null" } : cosString(filename)));
  if (metadata !== "absent") {
    dictSet(spec, "Desc", value(cosString(`Description Ω ${name}`)));
    dictSet(stream.dict, "Subtype", value(cosName("text/plain")));
    dictSet(stream.dict, "Params", value(cosDict({ Size: value(cosNumber(name.length)), CreationDate: value(cosString("D:20260101000000Z")), ModDate: value(cosString("D:20260201000000Z")), CheckSum: value(cosString("checksum")) })));
  }
  dictSet(document.cos.resolveDict(document.cos.rootRef)!, "Names", cosDict({ EmbeddedFiles: cosDict({ Names: cosArray([cosString(name), document.cos.allocateObject(spec)]) }) }));
  return document.save();
}

const cases: { metadata: "direct" | "indirect" | "absent"; filenames: Record<string, string | null> }[] = [
  ...(["direct", "indirect", "absent"] as const).map(metadata => ({ metadata, filenames: { F: "fallback.txt", UF: "展示 Ω.txt" } })),
  ...([{ F: "fallback.txt", UF: "display.txt" }, { F: "same.txt", UF: "same.txt" }, { F: "", UF: "display.txt" },
    { F: "fallback.txt" }, { UF: "display.txt" }, { F: "fallback.txt", UF: null }, { F: null, UF: "display.txt" }] satisfies Record<string, string | null>[])
    .map(filenames => ({ metadata: "direct" as const, filenames })),
];
for (const mode of ["buffered", "retained"] as const) for (const { metadata, filenames } of cases) for (const count of [1, 2]) {
  it(`${mode} preserves ${JSON.stringify(filenames)} and ${metadata} attachment metadata from ${count} inputs`, async () => {
    const names = ["first", "second"].slice(0, count), files = new Map(names.map(name => [name, fixture(name, metadata, filenames)]));
    const args = [...names, "out.pdf"];
    let output: Uint8Array;
    if (mode === "buffered") {
      assert.deepEqual(await runPdfuniteCli(args, files), { exitCode: 0, stdout: "", stderr: "" }); output = files.get("out.pdf")!;
    } else {
      const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
      for (const [name, bytes] of files) await writeFuseFile(fs, `/${name}`, bytes);
      const argumentValues = createCommandArguments(args), diagnostics: Uint8Array[] = [];
      const result = await createPdfuniteCommand().execute({ command: "pdfunite", args: argumentValues.args, argumentValues, cwd: "/", env: { TMPDIR: "/scratch" }, fs, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write(bytes: Uint8Array) { diagnostics.push(bytes); } } });
      assert.equal(result.exitCode, 0); assert.deepEqual(diagnostics, []);
      output = await readFuseFile(fs, "/out.pdf"); assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
    }
    const document = PdfDocument.load(output), cos = document.cos;
    assert.equal(document.pageCount, count); assert.equal(cos.infoRef, undefined);
    const catalog = cos.resolveDict(cos.rootRef)!, tree = cos.resolveDict(dictGet(cos.resolveDict(dictGet(catalog, "Names"))!, "EmbeddedFiles"))!;
    const pairs = cos.resolveArray(dictGet(tree, "Names"))!.items;
    assert.equal(pairs.length, count * 2);
    for (let index = 0; index < count; index++) {
      const spec = cos.resolveDict(pairs[index * 2 + 1])!, ef = cos.resolveDict(dictGet(spec, "EF"))!;
      for (const field of ["F", "UF"]) {
        const filename = cos.resolve(dictGet(spec, field));
        assert.equal(filename?.kind === "string" ? decodePdfString(filename) : filename?.kind === "null" ? null : filename, filenames[field]);
      }
      const stream = cos.resolve(dictGet(ef, "F"))!; assert.equal(stream.kind, "stream"); if (stream.kind !== "stream") throw new Error("Missing attachment stream");
      assert.equal(new TextDecoder().decode(cos.decodeStream(stream)), names[index]);
      const description = cos.resolve(dictGet(spec, "Desc")), subtype = cos.resolve(dictGet(stream.dict, "Subtype"));
      assert.equal(description?.kind === "string" ? decodePdfString(description) : description, metadata === "absent" ? undefined : `Description Ω ${names[index]}`);
      assert.equal(subtype?.kind === "name" ? subtype.decoded : subtype, metadata === "absent" ? undefined : "text/plain");
      const params = cos.resolveDict(dictGet(stream.dict, "Params"));
      if (metadata === "absent") assert.equal(params, undefined);
      else for (const [key, expected] of Object.entries({ Size: names[index]!.length, CreationDate: "D:20260101000000Z", ModDate: "D:20260201000000Z", CheckSum: "checksum" })) {
        const value = cos.resolve(dictGet(params!, key));
        assert.equal(value?.kind === "string" ? decodePdfString(value) : value?.kind === "number" ? value.value : value, expected);
      }
    }
  });
}
