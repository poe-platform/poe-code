import { expect, test, vi } from "vitest";
import { PdfDocument, PdfRetainedDocument, PdfRetainedPage, PdfError, cosArray, cosDict, cosName, cosNumber, cosRef, cosStream, serializeCosDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { FsError, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, type CommandContext } from "safe-bash-contracts";
import { createDiffpdfCommands } from "./index.js";

function pdf(filter?: string) {
  return serializeCosDocument({ rootRef: cosRef(1), objects: [
    { objectNumber: 1, generationNumber: 0, value: cosDict({ Type: cosName("Catalog"), Pages: cosRef(2) }) },
    { objectNumber: 2, generationNumber: 0, value: cosDict({ Type: cosName("Pages"), Count: cosNumber(1), Kids: cosArray([cosRef(3)]) }) },
    { objectNumber: 3, generationNumber: 0, value: cosDict({ Type: cosName("Page"), Parent: cosRef(2),
      MediaBox: cosArray([0, 0, 100, 100].map(value => cosNumber(value))), Contents: cosRef(4) }) },
    { objectNumber: 4, generationNumber: 0, value: cosStream(new TextEncoder().encode("q Q"),
      { compress: false, dict: cosDict(filter ? { Filter: cosName(filter) } : {}) }) },
  ] });
}

async function run(args: string[], bytes = pdf(), overrides: Partial<CommandContext> = {}, alias = "diffpdf") {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a.pdf", bytes);
  await writeFuseFile(fs, "/b.pdf", pdf());
  let stdout = "", stderr = "";
  try {
    const result = await createDiffpdfCommands().find(command => command.name === alias)!.execute({
      command: alias, args: createCommandArguments(args).args, cwd: "/", env: {}, fs,
      signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }, ...overrides,
    });
    expect(await readFuseFile(fs, "/a.pdf")).toEqual(bytes);
    expect(await readFuseFile(fs, "/b.pdf")).toEqual(pdf());
    return { ...result, stdout, stderr };
  } finally { await fs.destroy(); }
}

// The package contract promises status 2 for invalid input, including failures
// after loading the document. No native DiffPDF process is needed for this contract.
test.each([
  [["missing.pdf", "b.pdf"], "missing.pdf", "ENOENT"],
  [["a.pdf", "missing.pdf"], "missing.pdf", "ENOENT"],
  [["/", "b.pdf"], "/", "PDF source must be a regular file"],
] as const)("returns status 2 for unreadable inputs %j", async (args, file, error) => {
  expect(await run([...args])).toEqual({ exitCode: 2, stdout: "", stderr: expect.stringContaining(`diffpdf: ${file}: ${error}`) });
});

test("reports extraction errors after a successful PDF load", async () => {
  const bytes = pdf("Unsupported");
  expect(PdfDocument.load(bytes).pageCount).toBe(1);
  expect(await run(["a.pdf", "b.pdf"], bytes)).toEqual({
    exitCode: 2, stdout: "", stderr: "diffpdf: a.pdf: Unsupported streaming PDF filter: Unsupported\n",
  });
  expect(await run(["a.pdf", "b.pdf"])).toEqual({ exitCode: 0, stdout: "", stderr: "" });
});

test("pdfdiff reports the failing second input", async () => {
  expect(await run(["b.pdf", "a.pdf"], pdf("Unsupported"), {}, "pdfdiff")).toEqual({
    exitCode: 2, stdout: "", stderr: "diffpdf: a.pdf: Unsupported streaming PDF filter: Unsupported\n",
  });
});

test("handles page access errors when resolving margins", async () => {
  const spy = vi.spyOn(PdfRetainedPage.prototype, "attributes").mockImplementation(() => { throw new PdfError("E_PARSE", "invalid page"); });
  try {
    expect(await run(["--margins", "1,1,1,1", "a.pdf", "b.pdf"])).toEqual({
      exitCode: 2, stdout: "", stderr: "diffpdf: a.pdf: invalid page\n",
    });
  } finally { spy.mockRestore(); }
});

test("preserves PDF resource-limit and cancellation errors", async () => {
  for (const code of ["E_LIMIT", "E_CANCELLED"] as const) {
    const error = new PdfError(code, "stop extraction");
    const spy = vi.spyOn(PdfRetainedPage.prototype, "attributes").mockImplementation(() => { throw error; });
    try { await expect(run(["a.pdf", "b.pdf"])).rejects.toBe(error); }
    finally { spy.mockRestore(); }
  }
});

test("does not convert output failures to invalid-input status", async () => {
  const error = new FsError("EACCES");
  await expect(run(["missing.pdf", "b.pdf"], pdf(), { stderr: { async write() { throw error; } } })).rejects.toBe(error);
});

test("preserves load-time resource-limit errors", async () => {
  const error = new PdfError("E_LIMIT", "load limit exceeded");
  const spy = vi.spyOn(PdfRetainedDocument, "open").mockImplementation(() => { throw error; });
  try { await expect(run(["a.pdf", "b.pdf"])).rejects.toBe(error); }
  finally { spy.mockRestore(); }
});

test("cancellation takes precedence over an extraction error", async () => {
  const controller = new AbortController(), reason = new Error("cancel extraction");
  const spy = vi.spyOn(PdfRetainedPage.prototype, "attributes").mockImplementation(() => {
    controller.abort(reason);
    throw new PdfError("E_PARSE", "invalid page");
  });
  try { await expect(run(["a.pdf", "b.pdf"], pdf(), { signal: controller.signal })).rejects.toBe(reason); }
  finally { spy.mockRestore(); }
});
