import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { PdfDocument, PdfMemoryBudget, dictGet, type PdfCosDict } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftkCommand, runPdftkCli } from "./index.js";

function stream(doc: PdfDocument, dictionary: PdfCosDict, key: string) {
  const stream = doc.cos.resolve(dictGet(dictionary, key));
  expect(stream?.kind).toBe("stream");
  if (stream?.kind !== "stream") throw new Error("Missing stream");
  return doc.cos.decodeStream(stream);
}

async function execute(retained: boolean, args: string[], files: Map<string, Uint8Array>, maximum = 16 * 1024 * 1024) {
  const memoryBudget = new PdfMemoryBudget(maximum);
  if (!retained) {
    try { return await runPdftkCli(args, files, undefined, { memoryBudget }); }
    finally { expect(memoryBudget.liveBytes).toBe(0); memoryBudget.close(); }
  }
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch");
  for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
  const carrier = createCommandArguments(args);
  try {
    return await createPdftkCommand({ limits: { maxMemoryBytes: maximum } }).execute({
      command: "pdftk", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs, memoryBudget,
      signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} },
    });
  } finally {
    for (const entry of await readFuseDirectory(fs, "/")) {
      const name = new TextDecoder().decode(entry.name);
      if (name !== "scratch") files.set(`/${name}`, await readFuseFile(fs, `/${name}`));
    }
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    expect(memoryBudget.liveBytes).toBe(0);
    memoryBudget.close();
    await fs.destroy();
  }
}

// pdftk-java 3.3.3 preserves these decoded document/page streams on default burst.
for (const retained of [false, true]) for (const fixture of ["plain", "form"]) {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/burst-${fixture}.pdf`, import.meta.url)));
  it(`preserves ${fixture} document and selected-page XMP (retained=${retained})`, async () => {
    const source = PdfDocument.load(input), files = new Map([["/in.pdf", input.slice()]]);
    expect(await execute(retained, ["/in.pdf", "burst", "output", "/pg_%04d.pdf"], files)).toMatchObject({ exitCode: 0 });
    const documentXmp = stream(source, source.cos.resolveDict(source.cos.rootRef)!, "Metadata");
    expect(documentXmp).toHaveLength(297);
    for (let index = 0; index < source.pageCount; index++) {
      const output = PdfDocument.load(files.get(`/pg_${String(index + 1).padStart(4, "0")}.pdf`)!);
      expect(output.pageCount).toBe(1);
      expect(stream(output, output.cos.resolveDict(output.cos.rootRef)!, "Metadata")).toEqual(documentXmp);
      expect(stream(output, output.getPage(0).pageDict, "Metadata")).toEqual(stream(source, source.getPage(index).pageDict, "Metadata"));
      expect(output.getPage(0).getSize()).toEqual(source.getPage(index).getSize());
      expect(output.getPage(0).getRotation()).toBe(source.getPage(index).getRotation());
      expect(stream(output, output.getPage(0).pageDict, "Contents")).toEqual(stream(source, source.getPage(index).pageDict, "Contents"));
      expect(output.getFormFields()).toEqual(index === 0 ? source.getFormFields() : []);
      const annotations = output.cos.resolveArray(dictGet(output.getPage(0).pageDict, "Annots"));
      for (const reference of annotations?.items ?? []) {
        expect(output.cos.resolve(dictGet(output.cos.resolveDict(reference)!, "P"))).toBe(output.getPage(0).pageDict);
      }
    }
    expect(files.get("/in.pdf")).toEqual(input);
    expect(new TextDecoder().decode(files.get("/doc_data.txt"))).toContain(`NumberOfPages: ${source.pageCount}`);
  });

  it(`preserves ${fixture} input and seeded burst outputs on memory rejection (retained=${retained})`, async () => {
    const seed = new TextEncoder().encode("KEEP"), files = new Map([["/in.pdf", input.slice()], ["/pg_0001.pdf", seed], ["/doc_data.txt", seed]]);
    await expect(execute(retained, ["/in.pdf", "burst", "output", "/pg_%04d.pdf"], files, 0)).rejects.toThrow("memory");
    expect(files).toEqual(new Map([["/in.pdf", input], ["/pg_0001.pdf", seed], ["/doc_data.txt", seed]]));
  });
}

for (const retained of [false, true]) for (const operation of [[], ["cat"], ["fill_form", "/fields.fdf"]]) {
  it(`keeps drop_xmp effective for ${operation[0] ?? "rewrite"} (retained=${retained})`, async () => {
    const input = new Uint8Array(readFileSync(new URL("./fixtures/burst-form.pdf", import.meta.url)));
    const fields = new TextEncoder().encode("%FDF-1.2\n1 0 obj << /FDF << /Fields [<< /T (sample) /V (updated) >>] >> >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n");
    const files = new Map([["/in.pdf", input], ["/fields.fdf", fields]]);
    expect(await execute(retained, ["/in.pdf", ...operation, "output", "/out.pdf", "drop_xmp"], files)).toMatchObject({ exitCode: 0 });
    const output = PdfDocument.load(files.get("/out.pdf")!), source = PdfDocument.load(input);
    expect(dictGet(output.cos.resolveDict(output.cos.rootRef)!, "Metadata")).toBeUndefined();
    for (let index = 0; index < source.pageCount; index++) {
      expect(stream(output, output.getPage(index).pageDict, "Metadata")).toEqual(stream(source, source.getPage(index).pageDict, "Metadata"));
    }
    expect(files.get("/in.pdf")).toEqual(input);
  });
}
