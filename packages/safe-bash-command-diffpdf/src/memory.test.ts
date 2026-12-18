import { expect, test } from "vitest";
import { PdfDocument, PdfError, cosArray, cosDict, cosName, cosNumber, cosRef, cosStream, serializeCosDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, type CommandContext } from "safe-bash-contracts";
import { createDiffpdfCommands, type DiffpdfCommandsOptions } from "./index.js";

function pdf(text = "same") {
  const document = PdfDocument.create();
  document.addPage([100, 100]).drawText(text, { x: 10, y: 50, size: 10 });
  return document.save();
}

function allowance(maximum = Infinity) {
  const state = { live: 0, peak: 0, reservations: 0, rejectAt: Infinity, sizes: [] as number[] };
  return { state, reserve(bytes: number) {
    state.reservations++; state.sizes.push(bytes);
    if (state.reservations === state.rejectAt) throw new Error("host memory exhausted");
    if (bytes > maximum - state.live) throw new Error("host memory exhausted");
    state.live += bytes; state.peak = Math.max(state.peak, state.live);
    let released = false;
    return () => { expect(released).toBe(false); released = true; state.live -= bytes; };
  } };
}

async function compare(memoryBudget: ReturnType<typeof allowance>, b = pdf(), alias = "diffpdf", overrides: Partial<CommandContext> = {}, a = pdf(), options: DiffpdfCommandsOptions = {}) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a.pdf", a); await writeFuseFile(fs, "/b.pdf", b);
  let stdout = "", stderr = "";
  try {
    const result = await createDiffpdfCommands(options).find(command => command.name === alias)!.execute({
      command: alias, args: createCommandArguments(["a.pdf", "b.pdf"]).args,
      cwd: "/", env: {}, fs, memoryBudget, signal: new AbortController().signal,
      stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }, ...overrides,
    });
    return { ...result, stdout, stderr };
  } finally { await fs.destroy(); }
}

test.each(["diffpdf", "pdfdiff"])("%s consults caller admission before comparing real PDFs", async alias => {
  const budget = allowance(0);
  await expect(compare(budget, pdf(), alias)).rejects.toThrow("host memory exhausted");
  expect(budget.state.reservations).toBeGreaterThan(0);
  expect(budget.state.live).toBe(0);
});

test.each(["diffpdf", "pdfdiff"])("%s releases shared document and comparison reservations", async alias => {
  const budget = allowance(16 * 1024 * 1024);
  expect(await compare(budget, pdf(), alias)).toEqual({ exitCode: 0, stdout: "", stderr: "" });
  expect(await compare(budget, pdf("changed"), alias)).toEqual({ exitCode: 1, stdout: "Page 1 differs (text)\n", stderr: "" });
  expect(budget.state.peak).toBeGreaterThan(0);
  expect(budget.state.live).toBe(0);
});

test("retires earlier document reservations when the second input is malformed", async () => {
  const budget = allowance();
  expect(await compare(budget, new TextEncoder().encode("not a PDF"))).toMatchObject({ exitCode: 2, stdout: "" });
  expect(budget.state.peak).toBeGreaterThan(0);
  expect(budget.state.live).toBe(0);
});

test("retires reservations on mid-operation rejection, cancellation and output failure", async () => {
  const funded = allowance();
  await compare(funded);
  for (const rejection of [2, Math.floor(funded.state.reservations / 2), funded.state.reservations]) {
    const budget = allowance(); budget.state.rejectAt = rejection;
    await expect(compare(budget)).rejects.toMatchObject({ code: "E_LIMIT", message: "host memory exhausted" });
    expect(budget.state.live).toBe(0);
  }
  const controller = new AbortController(), reason = new Error("cancel comparison");
  const cancelled = allowance();
  await expect(compare(cancelled, pdf(), "diffpdf", { signal: controller.signal, memoryBudget: {
    reserve(bytes) {
      const release = cancelled.reserve(bytes);
      if (cancelled.state.reservations === 20) controller.abort(reason);
      return release;
    },
  } })).rejects.toBe(reason);
  expect(cancelled.state.live).toBe(0);
  const failed = allowance(), failure = new Error("broken output");
  await expect(compare(failed, pdf("changed"), "diffpdf", { stdout: { async write() { throw failure; } } })).rejects.toBe(failure);
  expect(failed.state.live).toBe(0);
});

function repeatedForm(repeats: number) {
  const font = cosDict({ Font: cosDict({ F1: cosDict({ Type: cosName("Font"), Subtype: cosName("Type1"), BaseFont: cosName("Helvetica") }) }) });
  return serializeCosDocument({ rootRef: cosRef(1), objects: [
    { objectNumber: 1, generationNumber: 0, value: cosDict({ Type: cosName("Catalog"), Pages: cosRef(2) }) },
    { objectNumber: 2, generationNumber: 0, value: cosDict({ Type: cosName("Pages"), Count: cosNumber(1), Kids: cosArray([cosRef(3)]) }) },
    { objectNumber: 3, generationNumber: 0, value: cosDict({ Type: cosName("Page"), Parent: cosRef(2),
      MediaBox: cosArray([0, 0, 100, 100].map(value => cosNumber(value))), Contents: cosArray([cosRef(4), cosRef(4)]),
      Resources: cosDict({ XObject: cosDict({ Form: cosRef(5) }) }) }) },
    { objectNumber: 4, generationNumber: 0, value: cosStream(new TextEncoder().encode("/Form Do\n".repeat(repeats)), { compress: true }) },
    { objectNumber: 5, generationNumber: 0, value: cosStream(new TextEncoder().encode("BT /F1 10 Tf 10 50 Td (compressed repeated text) Tj ET"), {
      compress: true, dict: cosDict({ Type: cosName("XObject"), Subtype: cosName("Form"), BBox: cosArray([0, 0, 100, 100].map(value => cosNumber(value))), Resources: font }),
    }) },
  ] });
}

test("decoded repeated content and Forms share the allowance with both documents", async () => {
  const small = repeatedForm(1), repeated = repeatedForm(8);
  const baseline = allowance(), expanded = allowance();
  expect((await compare(baseline, small, "diffpdf", {}, small)).exitCode).toBe(0);
  expect((await compare(expanded, repeated, "diffpdf", {}, repeated)).exitCode).toBe(0);
  expect(repeated.length).toBeLessThan(small.length + 100);
  expect(expanded.state.peak).toBeGreaterThan(baseline.state.peak + 10_000);
  const limited = allowance(baseline.state.peak);
  await expect(compare(limited, repeated, "diffpdf", {}, repeated)).rejects.toMatchObject({ code: "E_LIMIT" });
  expect(limited.state.live).toBe(0);
  const justShort = allowance(expanded.state.peak - 1);
  await expect(compare(justShort, repeated, "diffpdf", {}, repeated)).rejects.toMatchObject({ code: "E_LIMIT" });
  expect(justShort.state.live).toBe(0);
  expect(expanded.state.live).toBe(0);
});

test("nested comparisons keep the parent's live allowance and retire only their own reservations", async () => {
  const baseline = allowance(); await compare(baseline, pdf("changed"));
  const shared = allowance(baseline.state.peak + 256);
  const releaseParent = shared.reserve(256);
  let nested = false;
  await compare(shared, pdf("changed"), "diffpdf", { stdout: { async write() {
    const parentLive = shared.state.live;
    expect(parentLive).toBeGreaterThan(256);
    await expect(compare(shared)).rejects.toBeInstanceOf(PdfError);
    expect(shared.state.live).toBe(parentLive);
    nested = true;
  } } });
  expect(nested).toBe(true);
  expect(shared.state.live).toBe(256);
  releaseParent();
  expect(shared.state.live).toBe(0);
});

test.each(["--text", "--words", "--characters", "--layout"])("%s details and margins participate in shared admission", async mode => {
  const budget = allowance();
  const args = createCommandArguments([mode, "--details", "--margins", "1,1,1,1", "a.pdf", "b.pdf"]).args;
  expect(await compare(budget, pdf("changed"), "diffpdf", { args })).toMatchObject({ exitCode: 1, stdout: expect.stringContaining("Page 1 differs") });
  const limited = allowance(budget.state.peak - 1);
  await expect(compare(limited, pdf("changed"), "diffpdf", { args })).rejects.toMatchObject({ code: "E_LIMIT" });
  expect(limited.state.live).toBe(0);
  expect(budget.state.live).toBe(0);
});

test("zero and Infinity input and page limits remain explicit", async () => {
  const budget = allowance();
  await expect(compare(budget, pdf(), "diffpdf", {}, pdf(), { limits: { maxInputBytes: 0 } })).rejects.toThrow();
  await expect(compare(budget, pdf(), "diffpdf", {}, pdf(), { limits: { maxPages: 0 } })).rejects.toThrow("page limit");
  expect(await compare(budget, pdf(), "diffpdf", {}, pdf(), { limits: { maxInputBytes: Infinity, maxPages: Infinity } })).toEqual({ exitCode: 0, stdout: "", stderr: "" });
  expect(budget.state.live).toBe(0);
});

test("host reservation failures cannot be mistaken for PDF syntax errors", async () => {
  const budget = allowance();
  await expect(compare(budget, pdf(), "diffpdf", { memoryBudget: {
    reserve() { throw new PdfError("E_PARSE", "host refuses allocation"); },
  } })).rejects.toMatchObject({ code: "E_LIMIT", message: "host refuses allocation" });
});
