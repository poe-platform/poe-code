import { expect, it } from "vitest";
import { PdfDocument, PdfMemoryBudget } from "@poe-code/pdf-ast";
import { runPdftkCli, runPdftkCliSync } from "./index.js";

it.each([false, true])("buffered pdftk shares memory and preserves output (sync=%s)", async sync => {
  const document = PdfDocument.create(); document.addPage().drawText("same output", { x: 10, y: 20 });
  const files = new Map([["in.pdf", document.save()], ["out.pdf", new TextEncoder().encode("KEEP")]]);
  const argv = ["in.pdf", "cat", "1east", "output", "out.pdf", "keep_first_id"];
  const parent = new PdfMemoryBudget(16777216);
  const run = async (maximum: number) => sync
    ? runPdftkCliSync(argv, files, undefined, { limits: { maxMemoryBytes: maximum }, memoryBudget: parent })
    : runPdftkCli(argv, files, undefined, { limits: { maxMemoryBytes: maximum }, memoryBudget: parent });
  await expect(run(2048)).rejects.toThrow("memory");
  expect(new TextDecoder().decode(files.get("out.pdf"))).toBe("KEEP");
  expect(parent.liveBytes).toBe(0);
  const held = parent.reserve(parent.maxMemoryBytes - 2048);
  await expect(run(16777216)).rejects.toThrow("memory"); held();
  expect(parent.liveBytes).toBe(0);
  expect((await run(16777216)).exitCode).toBe(0);
  expect(parent.liveBytes).toBe(0);
  const expected = new Map(files); runPdftkCliSync(argv, expected);
  expect(files.get("out.pdf")).toEqual(expected.get("out.pdf"));
  expect(PdfDocument.load(files.get("out.pdf")!).getPage(0).getRotation()).toBe(90);
});

it("buffered pdftk returns the shared allowance after cancellation", async () => {
  const document = PdfDocument.create(); document.addPage();
  const files = new Map([["in.pdf", document.save()], ["out.pdf", new TextEncoder().encode("KEEP")]]);
  const memoryBudget = new PdfMemoryBudget(16777216), controller = new AbortController();
  const work = runPdftkCli(["in.pdf", "output", "out.pdf"], files, controller.signal, { memoryBudget });
  controller.abort(new Error("cancel PDF"));
  await expect(work).rejects.toThrow("cancel PDF");
  expect(memoryBudget.liveBytes).toBe(0);
  expect(new TextDecoder().decode(files.get("out.pdf"))).toBe("KEEP");
});
