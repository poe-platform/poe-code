import { expect, it, vi } from "vitest";
import { findPackageJSON } from "node:module";
import { dirname, join } from "node:path";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, PdfMemoryBudget, cosArray, cosDict, cosName, cosNumber, cosString, dictSet } from "../packages/pdf-ast/src/index.js";
const commandUrl = new URL("../packages/safe-bash-command-pdftk/src/index.ts", import.meta.url);
const { createCommandArguments } = await import(join(dirname(findPackageJSON("safe-bash-contracts", commandUrl)!), "dist/index.js"));
const dependency = findPackageJSON("@poe-code/pdf-ast", commandUrl)!;
vi.doMock(join(dirname(dependency), "dist/index.js"), () => import("../packages/pdf-ast/src/index.js"));
const { createPdftkCommand, runPdftkCli, runPdftkCliSync } = await import("../packages/safe-bash-command-pdftk/src/index.js");

for (const route of ["command", "async", "sync"]) for (const multiline of [false, true]) {
  it.each(["fdf", "xfdf"])(`preserves tabs through fill/export/import (${route}, multiline=${multiline}, %s)`, async format => {
    const doc = PdfDocument.create(), page = doc.addPage([160, 100]);
    const field = doc.cos.allocateObject(cosDict({ FT: cosName("Tx"), T: cosString("sample"), V: cosString("OLD"),
      Ff: cosNumber(multiline ? 4096 : 0), DA: cosString("/Helv 12 Tf 0 g"), Q: cosNumber(1),
      Subtype: cosName("Widget"), Rect: cosArray([10, 10, 150, 80].map(v => cosNumber(v))) }));
    dictSet(page.pageDict, "Annots", cosArray([field]));
    dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "AcroForm", cosDict({ Fields: cosArray([field]) }));
    const input = doc.save(), data = new TextEncoder().encode(format === "fdf"
      ? String.raw`%FDF-1.2
1 0 obj << /FDF << /Fields [<< /T (sample) /V (A\tB) >>] >> >> endobj`
      : '<xfdf><fields><field name="sample"><value>A&#9;B</value></field></fields></xfdf>');
    const files = new Map([["in.pdf", input], ["data", data], ["out.pdf", new TextEncoder().encode("KEEP")]]);
    const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
    for (const [name, bytes] of files) await writeFuseFile(fs, `/${name}`, bytes);
    async function run(args: string[], destination: string) {
      if (route !== "command") {
        const result = await (route === "sync" ? runPdftkCliSync : runPdftkCli)(args, files);
        expect(result.exitCode, result.stderr).toBe(0);
        return files.get(destination)!;
      }
      const carrier = createCommandArguments(args); let stderr = "";
      const result = await createPdftkCommand().execute({ command: "pdftk", args: carrier.args, argumentValues: carrier,
        cwd: "/", env: { TMPDIR: "/scratch" }, fs, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
      expect(result.exitCode, stderr).toBe(0);
      expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
      return readFuseFile(fs, `/${destination}`);
    }
    const filled = await run(["in.pdf", "fill_form", "data", "output", "out.pdf"], "out.pdf");
    const exported = await run(["out.pdf", "generate_fdf", "output", "export.fdf"], "export.fdf");
    expect(new TextDecoder().decode(exported)).toContain("/V (A\tB)");
    const imported = await run(["in.pdf", "fill_form", "export.fdf", "output", "roundtrip.pdf"], "roundtrip.pdf");
    for (const bytes of [filled, imported]) {
      const result = PdfDocument.load(bytes);
      expect(result.getFormFields()[0]!.value).toBe("A\tB");
      expect(result.getPage(0).evaluateDisplayList().glyphs.map(g => g.unicode).join("")).toBe("AB");
    }
    expect(files.get("in.pdf")).toEqual(input); expect(files.get("data")).toEqual(data);
    expect(await readFuseFile(fs, "/in.pdf")).toEqual(input); expect(await readFuseFile(fs, "/data")).toEqual(data);
  });
}

it.each(["command", "async", "sync"])("refuses tab fills with zero working memory without replacing inputs or output (%s)", async route => {
  const doc = PdfDocument.create(), page = doc.addPage([160, 100]);
  const field = doc.cos.allocateObject(cosDict({ FT: cosName("Tx"), T: cosString("sample"),
    Subtype: cosName("Widget"), Rect: cosArray([10, 10, 150, 80].map(v => cosNumber(v))) }));
  dictSet(page.pageDict, "Annots", cosArray([field]));
  dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "AcroForm", cosDict({ Fields: cosArray([field]) }));
  const input = doc.save(), data = new TextEncoder().encode('<xfdf><fields><field name="sample"><value>A&#9;B</value></field></fields></xfdf>');
  const sentinel = new TextEncoder().encode("KEEP"), args = ["in.pdf", "fill_form", "data", "output", "out.pdf"];
  const files = new Map([["in.pdf", input], ["data", data], ["out.pdf", sentinel]]);
  if (route === "command") {
    const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
    for (const [name, bytes] of files) await writeFuseFile(fs, `/${name}`, bytes);
    const carrier = createCommandArguments(args), memoryBudget = new PdfMemoryBudget(0);
    await expect(createPdftkCommand().execute({ command: "pdftk", args: carrier.args, argumentValues: carrier,
      cwd: "/", env: { TMPDIR: "/scratch" }, fs, memoryBudget, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} } })).rejects.toMatchObject({ code: "E_LIMIT" });
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    for (const [name, bytes] of files) expect(await readFuseFile(fs, `/${name}`)).toEqual(bytes);
  } else {
    const options = { limits: { maxMemoryBytes: 0 } };
    if (route === "sync") expect(() => runPdftkCliSync(args, files, undefined, options)).toThrow();
    else await expect(runPdftkCli(args, files, undefined, options)).rejects.toMatchObject({ code: "E_LIMIT" });
    expect(files.get("in.pdf")).toEqual(input); expect(files.get("data")).toEqual(data); expect(files.get("out.pdf")).toEqual(sentinel);
  }
});
