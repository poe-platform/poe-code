import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosString, dictGet, dictSet } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { expect, it } from "vitest";
import { createPdftkCommand } from "./index.js";

// pdftk's fill_form contract preserves FDF rich text and asks the viewer to
// regenerate appearances; plain fills must discard the previous rich value.
const markup = '<body xmlns="http://www.w3.org/1999/xhtml"><p><b>New value</b></p></body>';
it.each(["literal", "indirect", "plain"])("fills FDF %s rich text through the command", async mode => {
  const doc = PdfDocument.create(), page = doc.addPage([200, 100]);
  const field = doc.cos.allocateObject(cosDict({ FT: cosName("Tx"), T: cosString("name"),
    V: cosString("Old"), RV: cosString("<body>Old</body>"), Ff: cosNumber(1 << 25),
    Subtype: cosName("Widget"), Rect: cosArray([10, 10, 190, 40].map(v => cosNumber(v))) }));
  dictSet(page.pageDict, "Annots", cosArray([field]));
  dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "AcroForm", cosDict({ Fields: cosArray([field]) }));
  const input = doc.save();
  const data = new TextEncoder().encode(`%FDF-1.2\n1 0 obj << /FDF << /Fields [<< /T (name) /V (New value) ${mode === "plain" ? "" : `/RV ${mode === "indirect" ? "2 0 R" : `(${markup})`}`} >>] >> >> endobj\n2 0 obj (${markup}) endobj`);
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input); await writeFuseFile(fs, "/data.fdf", data);
  try {
    const carrier = createCommandArguments(["in.pdf", "fill_form", "data.fdf", "output", "out.pdf"]);
    let stderr = "", stdout = "";
    const result = await createPdftkCommand().execute({ command: "pdftk", args: carrier.args, argumentValues: carrier,
      cwd: "/", env: { TMPDIR: "/scratch" }, fs, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
    expect(result.exitCode, stderr).toBe(0); expect(stderr).toBe(""); expect(stdout).toBe("");
    const filled = PdfDocument.load(await readFuseFile(fs, "/out.pdf"));
    const form = filled.cos.resolveDict(dictGet(filled.cos.resolveDict(filled.cos.rootRef)!, "AcroForm"))!;
    const changed = filled.cos.resolveDict(filled.cos.resolveArray(dictGet(form, "Fields"))!.items[0])!;
    expect(dictGet(changed, "V")).toMatchObject({ kind: "string", bytes: cosString("New value").bytes });
    if (mode === "plain") expect(dictGet(changed, "RV")).toBeUndefined();
    else expect(dictGet(changed, "RV")).toMatchObject({ kind: "string", bytes: cosString(markup).bytes });
    expect(dictGet(form, "NeedAppearances")).toMatchObject({ kind: "boolean", value: mode !== "plain" });
    expect(await readFuseFile(fs, "/in.pdf")).toEqual(input);
    expect(await readFuseFile(fs, "/data.fdf")).toEqual(data);
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  } finally { await fs.destroy(); }
});
