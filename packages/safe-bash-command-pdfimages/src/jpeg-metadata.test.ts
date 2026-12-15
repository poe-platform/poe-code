import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfRetainedDecodedImage, PdfRetainedJpeg, PdfDocument, cosStream, dictSet, decodePng } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createPdfimagesCommand } from "./index.js";
import references from "./fixtures/jpeg-metadata/native.json" with { type: "json" };
import { bindFileOutputBudget } from "safe-bash-contracts/filesystem-output-budget";

vi.mock("@poe-code/pdf-ast", () => vi.importActual("../../pdf-ast/src/index.js"));

// Recorded Poppler 24.02 output for solid baseline/progressive RGB, Gray, CMYK
// and PDF dimensions differing from the JPEG. No native process runs in tests.
it.each(references)("lists and copies $name without coefficient or pixel work", async reference => {
  const fs = createMemoryFuseFileSystem();
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/jpeg-metadata/${reference.name}.pdf`, import.meta.url)));
  await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
  const writes = vi.spyOn(fs, "write");
  const open = vi.spyOn(PdfRetainedJpeg, "open"), rows = vi.spyOn(PdfRetainedDecodedImage.prototype, "rows");
  let live = 0, peak = 0;
  const memoryBudget = { reserve(bytes: number) {
    if (bytes > 64 * 1024 * 1024 - live) throw new Error("shared memory limit");
    live += bytes; peak = Math.max(peak, live);
    let released = false;
    return () => { if (!released) { released = true; live -= bytes; } };
  } };
  try {
    for (const flag of ["-list", "-j"]) {
      writes.mockClear();
      let stdout = "", stderr = "";
      const args = createCommandArguments([flag, "in.pdf", ...(flag === "-list" ? [] : ["out"])]);
      const result = await createPdfimagesCommand().execute({ command: "pdfimages", args: args.args, argumentValues: args,
        fs, cwd: "/", env: { TMPDIR: "/scratch" }, memoryBudget, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
      expect({ exitCode: result.exitCode, stderr }).toEqual({ exitCode: 0, stderr: "" });
      if (flag === "-list") {
        expect(stdout).toBe(reference.listing);
        expect(writes.mock.calls.reduce((sum, call) => sum + call[3].length, 0)).toBeLessThan(1024);
      }
      else expect(createHash("sha256").update(await readFuseFile(fs, "/out-000.jpg")).digest("hex")).toBe(reference.jpegSha256);
      expect(open).not.toHaveBeenCalled();
      expect(rows).not.toHaveBeenCalled();
      expect(peak).toBeGreaterThan(0); expect(live).toBe(0);
      expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    }
  } finally { writes.mockRestore(); open.mockRestore(); rows.mockRestore(); await fs.destroy(); }
});

it.each(["baseline", "progressive"])("keeps native PNG pixels after deferred %s metadata", async kind => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  await writeFuseFile(fs, "/in.pdf", new Uint8Array(readFileSync(new URL(`./fixtures/jpeg-metadata/jpeg-meta-512-${kind}.pdf`, import.meta.url))));
  const args = createCommandArguments(["-png", "in.pdf", "out"]), open = vi.spyOn(PdfRetainedJpeg, "open");
  try {
    const result = await createPdfimagesCommand().execute({ command: "pdfimages", args: args.args, argumentValues: args,
      fs, cwd: "/", env: { TMPDIR: "/scratch" }, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} } });
    expect(result.exitCode).toBe(0); expect(open).toHaveBeenCalledTimes(1);
    const actual = decodePng(await readFuseFile(fs, "/out-000.png"));
    const expected = decodePng(new Uint8Array(readFileSync(new URL("./fixtures/jpeg-metadata/native-512.png", import.meta.url))));
    expect([actual.width, actual.height]).toEqual([expected.width, expected.height]);
    expect(Buffer.from(actual.data).equals(Buffer.from(expected.data))).toBe(true);
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  } finally { open.mockRestore(); await fs.destroy(); }
});

it.each(["quota", "abort", "output", "listing-output"])("cleans native JPEG credits and preserves the destination after %s failure", async mode => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  await writeFuseFile(fs, "/in.pdf", new Uint8Array(readFileSync(new URL("./fixtures/jpeg-metadata/jpeg-meta-512-baseline.pdf", import.meta.url))));
  const keep = new TextEncoder().encode("KEEP"), failure = new Error("JPEG export failed"), controller = new AbortController();
  await writeFuseFile(fs, "/out-000.jpg", keep);
  let live = 0;
  const memoryBudget = { reserve(bytes: number) {
    if (bytes > (mode === "quota" ? 1024 * 1024 : 64 * 1024 * 1024) - live) throw failure;
    live += bytes; let released = false;
    return () => { if (!released) { released = true; live -= bytes; } };
  } };
  const args = createCommandArguments(mode === "listing-output" ? ["-list", "in.pdf"] : ["-j", "in.pdf", "out"]);
  const context = { command: "pdfimages", args: args.args, argumentValues: args, fs, cwd: "/", env: { TMPDIR: "/scratch" }, memoryBudget,
    registerCleanup() {}, signal: controller.signal, stdin: (async function* () {})(), stdout: { async write() { if (mode === "listing-output") throw failure; } }, stderr: { async write() {} } };
  bindFileOutputBudget(context, sink => ({ async write(bytes) {
    await sink.write(bytes);
    if (mode === "abort") controller.abort(failure);
    else throw failure;
  } }));
  try {
    const result = createPdfimagesCommand().execute(context);
    if (mode === "quota") await expect(result).rejects.toMatchObject({ code: "E_LIMIT", message: failure.message });
    else await expect(result).rejects.toBe(failure);
    expect(live).toBe(0); expect(await readFuseFile(fs, "/out-000.jpg")).toEqual(keep);
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  } finally { await fs.destroy(); }
});


it("lists ten occurrences without copying their JPEG payloads", async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  const doc = PdfDocument.load(new Uint8Array(readFileSync(new URL("./fixtures/jpeg-metadata/jpeg-meta-512-baseline.pdf", import.meta.url))));
  const page = doc.getPages()[0]!;
  dictSet(page.pageDict, "Contents", doc.cos.allocateObject(cosStream(new TextEncoder().encode("q 256 0 0 256 0 0 cm /Im0 Do Q\n".repeat(10)))));
  await writeFuseFile(fs, "/in.pdf", doc.save());
  const writes = vi.spyOn(fs, "write");
  const args = createCommandArguments(["-list", "in.pdf"]);
  let stdout = "", stderr = "";
  try {
    const result = await createPdfimagesCommand().execute({ command: "pdfimages", args: args.args, argumentValues: args,
      fs, cwd: "/", env: { TMPDIR: "/scratch" }, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
    expect({ exitCode: result.exitCode, stderr }).toEqual({ exitCode: 0, stderr: "" });
    const listing = references.find(reference => reference.name === "jpeg-meta-512-baseline")!.listing.split("\n");
    expect(stdout).toBe(listing.slice(0, 2).join("\n") + "\n" + Array.from({ length: 10 }, (_, i) => listing[2]!.replace("     0 image", `     ${i} image`)).join("\n") + "\n");
    expect(writes.mock.calls.reduce((sum, call) => sum + call[3].length, 0)).toBeLessThan(4096);
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  } finally { writes.mockRestore(); await fs.destroy(); }
});
