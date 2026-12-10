import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import {
  PdfDocument, cosArray, cosDict, cosName, cosNumber, cosStream, cosString,
  dictGet, dictSet, getDocumentFormFields, renderPdfPageToBitmap,
} from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftkCommand, runPdftkCli } from "./index.js";

it.each(["retained", "memory"])("preserves Off appearances when flattening %s forms", async mode => {
  const doc = PdfDocument.create(), page = doc.addPage([150, 100]);
  const appearances = ["1 0 0", "0 1 0"].map(color => doc.cos.allocateObject(cosStream(
    new TextEncoder().encode(`${color} rg 0 0 20 20 re f`),
    { compress: true, dict: cosDict({ BBox: cosArray([0, 0, 20, 20].map(value => cosNumber(value))) }) },
  )));
  const widgets = ["Off", "Yes", "Yes", "Off"].map((state, index) => cosDict({
    Subtype: cosName("Widget"), AS: cosName(state),
    Rect: cosArray([10 + index * 30, 40, 30 + index * 30, 60].map(value => cosNumber(value))),
    AP: cosDict({ N: cosDict({ Off: appearances[0]!, Yes: appearances[1]! }) }),
  }));
  for (const [index, name] of ["unchecked", "checked"].entries()) {
    dictSet(widgets[index]!, "FT", cosName("Btn"));
    dictSet(widgets[index]!, "T", cosString(name));
    dictSet(widgets[index]!, "V", cosName(index === 0 ? "Off" : "Yes"));
  }
  const refs = widgets.map(widget => doc.cos.allocateObject(widget));
  const radio = doc.cos.allocateObject(cosDict({
    FT: cosName("Btn"), Ff: cosNumber(32768), T: cosString("radio"),
    V: cosName("Yes"), Kids: cosArray(refs.slice(2)),
  }));
  for (const widget of widgets.slice(2)) dictSet(widget, "Parent", radio);
  dictSet(page.pageDict, "Annots", cosArray(refs));
  dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "AcroForm", cosDict({
    Fields: cosArray([...refs.slice(0, 2), radio]),
  }));

  const argv = ["in.pdf", "output", "out.pdf", "flatten"];
  let output: Uint8Array;
  if (mode === "memory") {
    const files = new Map([["in.pdf", doc.save()]]);
    const result = await runPdftkCli(argv, files);
    expect(result.exitCode, result.stderr).toBe(0);
    output = files.get("out.pdf")!;
  } else {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/scratch");
    await writeFuseFile(fs, "/in.pdf", doc.save());
    const args = createCommandArguments(argv);
    let stderr = "";
    const result = await createPdftkCommand().execute({
      command: "pdftk", args: args.args, argumentValues: args, cwd: "/", env: { TMPDIR: "/scratch" },
      fs:fs, signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    expect(result.exitCode, stderr).toBe(0);
    output = await readFuseFile(fs, "/out.pdf");
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  }

  const flattened = PdfDocument.load(output);
  expect(getDocumentFormFields(flattened.cos)).toEqual([]);
  expect(flattened.cos.resolveArray(dictGet(flattened.getPage(0).pageDict, "Annots"))?.items).toEqual([]);
  const bitmap = renderPdfPageToBitmap(flattened.cos, 0, { dpi: 72, hideAnnotations: true });
  for (const [index, label] of ["unchecked checkbox", "checked checkbox", "selected radio", "unselected radio"].entries()) {
    const offset = (50 * bitmap.width + 20 + index * 30) * 4;
    expect([...bitmap.data.slice(offset, offset + 3)], label).toEqual(
      index === 0 || index === 3 ? [255, 0, 0] : [0, 255, 0],
    );
  }
});
