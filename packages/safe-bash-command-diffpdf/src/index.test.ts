import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, test } from "vitest";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosRef, cosStream, serializeCosDocument, type PdfCosNode } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { registerYieldCheckpoint } from "safe-bash-contracts/yield";
import { createDiffpdfCommand, createDiffpdfCommands, type DiffpdfCommandsOptions } from "./index.js";

function pdf(text: string, x = 10) {
  const doc = PdfDocument.create(); doc.addPage([100, 100]).drawText(text, { x, y: 50, size: 10 }); return doc.save();
}
async function compare(a: Uint8Array, b: Uint8Array, args = ["a.pdf", "b.pdf"], options: DiffpdfCommandsOptions = {}, signal = new AbortController().signal, alias = "diffpdf") {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a.pdf", a); await writeFuseFile(fs, "/b.pdf", b);
  let stdout = ""; let stderr = "";
  const result = await createDiffpdfCommands(options).find(command => command.name === alias)!.execute({ command: alias, args: createCommandArguments(args).args,
    cwd: "/", env: {}, fs, signal, stdin: (async function* () {})(),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
  return { ...result, stdout, stderr };
}

function geometryPdf(page: Record<string, PdfCosNode> = {}, parent: Record<string, PdfCosNode> = {}) {
  return serializeCosDocument({
    rootRef: cosRef(1),
    objects: [
      { objectNumber: 1, generationNumber: 0, value: cosDict({ Type: cosName("Catalog"), Pages: cosRef(2) }) },
      { objectNumber: 2, generationNumber: 0, value: cosDict({ Type: cosName("Pages"), Count: cosNumber(1), Kids: cosArray([cosRef(3)]),
        MediaBox: cosArray([0, 0, 200, 200].map(value => cosNumber(value))), ...parent }) },
      { objectNumber: 3, generationNumber: 0, value: cosDict({ Type: cosName("Page"), Parent: cosRef(2), Contents: cosRef(4),
        Resources: cosDict({ Font: cosDict({ F1: cosDict({ Type: cosName("Font"), Subtype: cosName("Type1"), BaseFont: cosName("Helvetica") }) }) }), ...page }) },
      { objectNumber: 4, generationNumber: 0, value: cosStream(new TextEncoder().encode("BT /F1 12 Tf 20 150 Td (VISIBLE) Tj ET")) },
    ],
  });
}

test("layout detects a CropBox-only change while text remains equal through both aliases", async () => {
  const original = geometryPdf();
  const cropped = geometryPdf({ CropBox: cosArray([0, 0, 100, 100].map(value => cosNumber(value))) });
  for (const alias of ["diffpdf", "pdfdiff"]) {
    for (const [a, b, exitCode] of [[original, original, 0], [original, cropped, 1]] as const) {
      expect(await compare(a, b, ["--layout", "a.pdf", "b.pdf"], {}, undefined, alias))
        .toEqual({ exitCode, stdout: exitCode ? "Page 1 differs (layout)\n" : "", stderr: "" });
    }
    expect(await compare(original, cropped, ["--text", "a.pdf", "b.pdf"], {}, undefined, alias))
      .toEqual({ exitCode: 0, stdout: "", stderr: "" });
  }
});

test("layout compares effective inherited boxes and normalized rotation", async () => {
  const attributes = { MediaBox: cosArray([10, 20, 210, 220].map(value => cosNumber(value))),
    CropBox: cosArray([20, 30, 190, 180].map(value => cosNumber(value))), Rotate: cosNumber(90) };
  expect(await compare(geometryPdf(attributes), geometryPdf({}, attributes), ["--layout", "a.pdf", "b.pdf"]))
    .toEqual({ exitCode: 0, stdout: "", stderr: "" });
  expect(await compare(geometryPdf(attributes), geometryPdf({ ...attributes, Rotate: cosNumber(450) }), ["--layout", "a.pdf", "b.pdf"]))
    .toEqual({ exitCode: 0, stdout: "", stderr: "" });
});

test.each([
  ["explicit CropBox", { CropBox: cosArray([0, 0, 200, 200].map(value => cosNumber(value))) }],
  ["oversized CropBox", { CropBox: cosArray([-10, -20, 210, 220].map(value => cosNumber(value))) }],
  ["reversed corners", { MediaBox: cosArray([200, 200, 0, 0].map(value => cosNumber(value))), CropBox: cosArray([200, 200, 0, 0].map(value => cosNumber(value))) }],
  ["explicit UserUnit", { UserUnit: cosNumber(1) }],
])("layout ignores equivalent default geometry: %s", async (_name, attributes) => {
  expect(await compare(geometryPdf(), geometryPdf(attributes), ["--layout", "a.pdf", "b.pdf"]))
    .toEqual({ exitCode: 0, stdout: "", stderr: "" });
});

test.each([
  ["CropBox origin", { CropBox: cosArray([0, 0, 100, 100].map(value => cosNumber(value))) }, { CropBox: cosArray([10, 20, 110, 120].map(value => cosNumber(value))) }],
  ["MediaBox origin", {}, { MediaBox: cosArray([10, 20, 210, 220].map(value => cosNumber(value))) }],
  ["UserUnit scale", {}, { UserUnit: cosNumber(2) }],
])("layout detects %s", async (_name, a, b) => {
  expect(await compare(geometryPdf(a), geometryPdf(b), ["--layout", "a.pdf", "b.pdf"]))
    .toEqual({ exitCode: 1, stdout: "Page 1 differs (layout)\n", stderr: "" });
  expect(await compare(geometryPdf(a), geometryPdf(b), ["--text", "a.pdf", "b.pdf"]))
    .toEqual({ exitCode: 0, stdout: "", stderr: "" });
});

test("detects interior word movement without changing text or outer line bounds", async () => {
  const make = (middle: number) => {
    const doc = PdfDocument.create(); const page = doc.addPage([100, 100]);
    for (const [text, x] of [["A", 10], ["B", middle], ["C", 70]] as const) page.drawText(text, { x, y: 50, size: 10 });
    return doc.save();
  };
  expect((await compare(make(30), make(40))).exitCode).toBe(0);
  expect((await compare(make(30), make(40), ["--layout", "a.pdf", "b.pdf"])).exitCode).toBe(1);
});

test("reports extra and missing blank pages", async () => {
  const a = PdfDocument.create(); a.addPage([100, 100]);
  const b = PdfDocument.create(); b.addPage([100, 100]); b.addPage([100, 100]);
  for (const [old, next] of [[a, b], [b, a]]) {
    for (const mode of ["text", "layout"]) {
      expect(await compare(old!.save(), next!.save(), [`--${mode}`, "a.pdf", "b.pdf"]))
        .toMatchObject({ exitCode: 1, stdout: `Page 2 differs (${mode})\n` });
    }
  }
});

test("layout retains font geometry comparisons for unchanged text", async () => {
  const make = (font: "Courier" | "Courier-Bold", size: number) => {
    const doc = PdfDocument.create();
    doc.addPage([200, 200]).drawText("VISIBLE", { x: 20, y: 150, font, size });
    return doc.save();
  };
  const original = make("Courier", 12);
  for (const changed of [make("Courier-Bold", 12), make("Courier", 14)]) {
    expect((await compare(original, changed)).exitCode).toBe(0);
    expect(await compare(original, changed, ["--layout", "a.pdf", "b.pdf"]))
      .toEqual({ exitCode: 1, stdout: "Page 1 differs (layout)\n", stderr: "" });
  }
});

test("layout detects page size and rotation even on blank pages", async () => {
  const original = PdfDocument.create(); original.addPage([100, 100]);
  const changed = PdfDocument.create(); const page = changed.addPage([100, 100]); page.setRotation(90);
  expect((await compare(original.save(), changed.save())).exitCode).toBe(0);
  expect((await compare(original.save(), changed.save(), ["--layout", "a.pdf", "b.pdf"])).exitCode).toBe(1);
  page.setRotation(0); page.setSize(100, 200);
  expect((await compare(original.save(), changed.save(), ["--layout", "a.pdf", "b.pdf"])).exitCode).toBe(1);
});

test("malformed PDFs return an error distinct from differences", async () => {
  const result = await compare(new TextEncoder().encode("not a PDF"), pdf("valid"));
  expect(result.exitCode).toBe(2);
  expect(result.stderr).toContain("diffpdf:");
  expect(result.stdout).toBe("");
});

test.each([["--invalid", "a.pdf", "b.pdf"], [], ["a.pdf"], ["a.pdf", "b.pdf", "c.pdf"]])("rejects invalid invocation %j", async (...args) => {
  expect(await compare(new Uint8Array(), new Uint8Array(), args)).toMatchObject({ exitCode: 2, stdout: "" });
});

// DiffPDF 2.1.3.1 main.cpp accepts these flags; textitem.cpp compares
// word tokens or their characters, without inter-word spacing in character mode.
test.each(["--words", "-w", "--characters", "-c"])("accepts upstream comparison option %s", async option => {
  expect(await compare(pdf("same"), pdf("same", 20), [option, "a.pdf", "b.pdf"]))
    .toEqual({ exitCode: 0, stdout: "", stderr: "" });
  const mode = option === "--words" || option === "-w" ? "words" : "characters";
  expect(await compare(pdf("same"), pdf("changed"), [option, "a.pdf", "b.pdf"]))
    .toEqual({ exitCode: 1, stdout: `Page 1 differs (${mode})\n`, stderr: "" });
});

test("word mode retains word boundaries while character mode ignores them", async () => {
  const a = pdf("A B"), b = pdf("AB");
  expect(await compare(a, b, ["--words", "a.pdf", "b.pdf"]))
    .toEqual({ exitCode: 1, stdout: "Page 1 differs (words)\n", stderr: "" });
  expect(await compare(a, b, ["--characters", "a.pdf", "b.pdf"]))
    .toEqual({ exitCode: 0, stdout: "", stderr: "" });
});

test("the final mode wins and the pdfdiff alias accepts upstream options", async () => {
  expect(await compare(pdf("A B"), pdf("AB"), ["-w", "-c", "a.pdf", "b.pdf"], {}, undefined, "pdfdiff"))
    .toEqual({ exitCode: 0, stdout: "", stderr: "" });
  expect(await compare(pdf("A B"), pdf("AB"), ["-c", "--text", "a.pdf", "b.pdf"]))
    .toEqual({ exitCode: 1, stdout: "Page 1 differs (text)\n", stderr: "" });
});

test.each(["--help", "-h"])("%s shows supported modes without reading PDFs", async option => {
  expect(await compare(new Uint8Array(), new Uint8Array(), [option]))
    .toEqual({ exitCode: 0, stdout: "Usage: diffpdf [--text|--layout|--words|-w|--characters|-c] OLD.pdf NEW.pdf\n  --help, -h  Show help.\nExit 0: equal, 1: different, 2: invalid invocation.\n", stderr: "" });
});

test("bounds combined input and page count", async () => {
  const bytes = pdf("limits");
  await expect(compare(bytes, bytes, undefined, { limits: { maxInputBytes: bytes.length } })).rejects.toThrow("input byte limit");
  await expect(compare(bytes, bytes, undefined, { limits: { maxPages: 0 } })).rejects.toThrow("page limit");
});

test("honors cancellation before parsing malformed input", async () => {
  const controller = new AbortController(); const reason = new Error("cancel before parse");
  registerYieldCheckpoint(controller.signal, () => controller.abort(reason));
  await expect(compare(new TextEncoder().encode("not a PDF"), pdf("valid"), undefined, {}, controller.signal)).rejects.toBe(reason);
});


test("detects text and layout differences independently", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a.pdf", pdf("Contract"));
  await writeFuseFile(fs, "/b.pdf", pdf("Contract", 20));
  const run = async (args: string[]) => {
    let stdout = "";
    const result = await createDiffpdfCommand().execute({ command: "diffpdf", args: createCommandArguments(args).args,
      cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } }, stderr: { async write() {} } });
    return { ...result, stdout };
  };
  expect((await run(["--text", "a.pdf", "b.pdf"])).exitCode).toBe(0);
  expect(await run(["--layout", "a.pdf", "b.pdf"])).toMatchObject({ exitCode: 1, stdout: "Page 1 differs (layout)\n" });
  await writeFuseFile(fs, "/b.pdf", pdf("Changed"));
  expect((await run(["a.pdf", "b.pdf"])).exitCode).toBe(1);
});
