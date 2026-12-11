import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import * as pdf from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftkCommand, runPdftkCli, runPdftkCliSync } from "./index.js";

vi.mock("@poe-code/pdf-ast", async importOriginal => {
  const actual = await importOriginal<typeof pdf>();
  return { ...actual, setDocumentFormField: vi.fn(actual.setDocumentFormField), editRetainedDocument: vi.fn(actual.editRetainedDocument) };
});

for (const route of ["command", "async", "sync"]) {
  it.each([
    new pdf.PdfError("E_LIMIT", "form work limit"),
    new pdf.PdfError("E_CANCELLED", "form cancelled"),
    new TypeError("unexpected form error"),
    Object.assign(new Error("unrelated capability error"), { code: "E_CAPABILITY" })
  ])(`propagates form errors unchanged (${route}): %s`, async reason => {
    const doc = pdf.PdfDocument.create(); doc.addPage();
    const input = doc.save(), original = input.slice();
    const data = new TextEncoder().encode("name=Alex Morgan"), sentinel = new TextEncoder().encode("DESTINATION INTACT");
    const args = ["in.pdf", "fill_form", "data", "output", "out.pdf"];
    const files = new Map([["in.pdf", input], ["data", data], ["out.pdf", sentinel]]);
    if (route === "command") {
      const fs = createMemoryFuseFileSystem();
      await mkdirFusePath(fs, "/scratch");
      for (const [name, bytes] of files) await writeFuseFile(fs, `/${name}`, bytes);
      vi.mocked(pdf.editRetainedDocument).mockRejectedValueOnce(reason);
      const carrier = createCommandArguments(args);
      const stdout = vi.fn(), stderr = vi.fn();
      await expect(createPdftkCommand().execute({ command: "pdftk", args: carrier.args, argumentValues: carrier,
        cwd: "/", env: { TMPDIR: "/scratch" }, fs, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { write: stdout }, stderr: { write: stderr } })).rejects.toBe(reason);
      expect(stdout).not.toHaveBeenCalled(); expect(stderr).not.toHaveBeenCalled();
      expect(await readFuseFile(fs, "/in.pdf")).toEqual(original);
      expect(await readFuseFile(fs, "/out.pdf")).toEqual(sentinel);
      expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    } else {
      vi.mocked(pdf.setDocumentFormField).mockImplementationOnce(() => { throw reason; });
      if (route === "sync") expect(() => runPdftkCliSync(args, files)).toThrow(reason);
      else await expect(runPdftkCli(args, files)).rejects.toBe(reason);
      expect(files.get("in.pdf")).toEqual(original);
      expect(files.get("out.pdf")).toEqual(sentinel);
    }
  });
}
