import { afterEach, expect, test, vi } from "vitest";
import { PdfDocument, type PdfTextLine } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, type CommandContext } from "safe-bash-contracts";
import { registerYieldCheckpoint } from "safe-bash-contracts/yield";
import { createDiffpdfCommands } from "./index.js";
import { extractLines } from "./page.js";

vi.mock("./page.js", () => ({ extractLines: vi.fn() }));
afterEach(() => vi.resetAllMocks());

function line(text: string): PdfTextLine {
  return { text, bbox: [10, 10, 90, 20], baselineY: 20, words: [
    { text, bbox: [10, 10, 90, 20], fontSize: 10, fontName: "Helvetica", glyphs: [] },
  ] };
}

function allowance() {
  const state = { live: 0, bytes: 0, reservations: 0 };
  return { state, reserve(bytes: number) {
    state.live += bytes; state.bytes += bytes; state.reservations++;
    return () => { state.live -= bytes; };
  } };
}

async function compare(a: string, b: string, mode = "text", alias = "diffpdf", overrides: Partial<CommandContext> = {}) {
  vi.mocked(extractLines).mockResolvedValueOnce([line(a)]).mockResolvedValueOnce([line(b)]);
  const fs = createMemoryFuseFileSystem(), doc = PdfDocument.create();
  doc.addPage([100, 100]);
  await writeFuseFile(fs, "/a.pdf", doc.save()); await writeFuseFile(fs, "/b.pdf", doc.save());
  let stdout = "", stderr = "";
  try {
    const result = await createDiffpdfCommands().find(command => command.name === alias)!.execute({
      command: alias, args: createCommandArguments([`--${mode}`, "--details", "a.pdf", "b.pdf"]).args,
      cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }, ...overrides,
    });
    return { ...result, stdout, stderr };
  } finally { await fs.destroy(); }
}

// Recorded finite map: DiffPDF 2.1.3.1 generic.hpp canonicalizedCharacter,
// applied by textitem.cpp getWords/getCharacters. U+2212 is deliberately absent.
test.each([
  ["soft hyphen", "\u00ad", "-"], ["hyphen", "\u2010", "-"],
  ["nonbreaking hyphen", "\u2011", "-"], ["hyphen bullet", "\u2043", "-"],
  ["left quote", "\u0093", "\u201c"], ["right quote", "\u0094", "\u201d"],
])("canonicalizes %s in each text comparison mode", async (_name, source, target) => {
  for (const mode of ["text", "words", "characters"]) {
    expect(await compare(`a${source}b`, `a${target}b`, mode)).toEqual({ exitCode: 0, stdout: "", stderr: "" });
  }
});

test("pdfdiff shares canonicalization and identity controls", async () => {
  expect(await compare("\u00ad\u2010\u2011\u2043\u0093\u0094", "----\u201c\u201d", "text", "pdfdiff"))
    .toEqual({ exitCode: 0, stdout: "", stderr: "" });
  expect(await compare("a-\u201c\u201d\u2212😀", "a-\u201c\u201d\u2212😀"))
    .toEqual({ exitCode: 0, stdout: "", stderr: "" });
  for (const [a, b] of [["a-b", "a\u2212b"], ["a-b", "c-b"]]) {
    expect(await compare(a!, b!)).toMatchObject({ exitCode: 1, stdout: expect.stringContaining("Page 1 differs (text)\n"), stderr: "" });
  }
});

test("layout preserves literal Unicode", async () => {
  expect(await compare("a-b", "a\u2010b", "layout"))
    .toMatchObject({ exitCode: 1, stdout: expect.stringContaining("Page 1 differs (layout)\n"), stderr: "" });
});

test("normalization work and shared admission scale linearly with code units", async () => {
  const measurements = [];
  for (const length of [0, 4096, 8192, 16384]) {
    const memoryBudget = allowance(), controller = new AbortController();
    let checkpoints = 0;
    registerYieldCheckpoint(controller.signal, () => { checkpoints++; });
    expect(await compare("\u2010".repeat(length), "-".repeat(length), "text", "diffpdf", { memoryBudget, signal: controller.signal }))
      .toEqual({ exitCode: 0, stdout: "", stderr: "" });
    expect(memoryBudget.state.live).toBe(0);
    measurements.push({ length, checkpoints, ...memoryBudget.state });
  }
  const baseline = measurements[0]!;
  for (const measurement of measurements.slice(1)) {
    expect(measurement.checkpoints - baseline.checkpoints).toBe(2 * measurement.length / 4096);
    expect(measurement.bytes - baseline.bytes).toBe(128 * measurement.length);
    expect(measurement.reservations).toBe(baseline.reservations);
  }
});

test.each(["abort", "checkpoint failure"])("retires comparison memory on %s during a long normalized scan", async kind => {
  const memoryBudget = allowance(), controller = new AbortController(), reason = new Error(kind);
  let scanning = 0;
  registerYieldCheckpoint(controller.signal, () => {
    if (vi.mocked(extractLines).mock.calls.length === 1 && ++scanning === 2) {
      if (kind === "abort") controller.abort(reason);
      else throw reason;
    }
  });
  await expect(compare("\u2010".repeat(16384), "-".repeat(16384), "text", "diffpdf", { memoryBudget, signal: controller.signal }))
    .rejects.toBe(reason);
  expect(scanning).toBe(2);
  expect(memoryBudget.state.live).toBe(0);
});
