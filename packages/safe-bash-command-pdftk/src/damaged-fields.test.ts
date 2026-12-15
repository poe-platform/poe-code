import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosRef, cosString, dictGet, dictSet } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { expect, it, vi } from "vitest";
import { createPdftkCommand } from "./index.js";

vi.mock("@poe-code/pdf-ast", () => vi.importActual("../../pdf-ast/src/index.js"));

it.each(["root", "child", "widgets", "fields-array", "kids-array", "linked"])("fills only intact field trees: %s", async damage => {
  const doc = PdfDocument.create(), page = doc.addPage([200, 100]);
  const widget = doc.cos.allocateObject(cosDict({T: cosString("answer"), FT: cosName("Tx"), Subtype: cosName("Widget"), V: cosString("OLD"), Rect: cosArray([10, 10, 190, 40].map(v => cosNumber(v)))}));
  dictSet(page.pageDict, "Annots", cosArray([widget]));
  const parent = doc.cos.allocateObject(cosDict({Kids: damage === "kids-array" ? cosRef(999) : cosArray([cosRef(999)]), ...(damage === "widgets" ? {T: cosString("answer"), FT: cosName("Tx")} : {})}));
  dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "AcroForm", cosDict({Fields: damage === "fields-array" ? cosRef(999) : cosArray([damage === "root" ? cosRef(999) : damage === "linked" ? widget : parent])}));
  const input = doc.save(), data = new TextEncoder().encode("answer=NEW"), keep = new TextEncoder().encode("KEEP");
  // Inspect the page widget separately from the damaged active field tree.
  const parsed = PdfDocument.load(input);
  expect(dictGet(parsed.cos.resolveDict(widget)!, "V")).toMatchObject({kind: "string", bytes: cosString("OLD").bytes});
  expect(dictGet(parsed.getPage(0).pageDict, "Annots")).toMatchObject({kind: "array", items: [{kind: "ref", objectNumber: widget.objectNumber}]});
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  for (const [path, bytes] of [["/in", input], ["/data", data], ["/out", keep]] as const) await writeFuseFile(fs, path, bytes);
  const args = createCommandArguments(["in", "fill_form", "data", "output", "out"]); let stderr = "";
  const result = await createPdftkCommand().execute({command: "pdftk", args: args.args, argumentValues: args, cwd: "/", env: {TMPDIR: "/scratch"}, fs, signal: new AbortController().signal, stdin: (async function*(){})(), stdout: {async write(){}}, stderr: {async write(bytes){stderr += new TextDecoder().decode(bytes);}}});
  if (damage === "linked") {
    expect(result.exitCode, stderr).toBe(0);
    const output = PdfDocument.load(await readFuseFile(fs, "/out"));
    expect(dictGet(output.cos.resolveDict(widget)!, "V")).toMatchObject({kind: "string", bytes: cosString("NEW").bytes});
    expect(output.getFormFields()[0]?.value).toBe("NEW");
  } else {
    expect(result.exitCode).not.toBe(0); expect(stderr).toContain("invalid PDF form");
    expect(await readFuseFile(fs, "/out")).toEqual(keep);
  }
  expect(await readFuseFile(fs, "/in")).toEqual(input); expect(await readFuseFile(fs, "/data")).toEqual(data);
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});
