import { expect, it, vi } from "vitest";
import { PdfDocument, PdfRetainedDecodedImage, encodeJpeg } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { bindFileOutputBudget } from "safe-bash-contracts/filesystem-output-budget";
import { createPdfimagesCommand } from "./index.js";

function budget(maximum: number) {
  let live = 0, peak = 0, reservations = 0;
  return {
    get live() { return live; }, get peak() { return peak; }, get reservations() { return reservations; },
    reserve(bytes: number) {
      if (bytes > maximum - live) throw new Error("shared working-memory limit");
      live += bytes; peak = Math.max(peak, live); reservations++;
      let released = false;
      return () => { if (!released) { released = true; live -= bytes; } };
    },
  };
}

async function fixture(flags: string[], stdin = false, imageCount = 1) {
  const doc = PdfDocument.create();
  const pixels = new Uint8Array(32 * 32 * 3).fill(80);
  const jpeg = encodeJpeg({ width: 1, height: 1, data: Uint8Array.of(40, 80, 160, 255) });
  const image = flags.includes("-j") ? doc.embedJpg(jpeg) : doc.embedRgbImage(32, 32, pixels);
  for (let i = 0; i < imageCount; i++) doc.addPage([32, 32]).drawImage(image, { x: 0, y: 0, width: 32, height: 32 });
  const input = doc.save(), fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/tmp");
  await writeFuseFile(fs, "/in.pdf", input);
  const extension = flags.includes("-j") ? "jpg" : flags.includes("-png") ? "png" : flags.includes("-tiff") ? "tif" : "ppm";
  const destination = `/out-000.${extension}`, original = new TextEncoder().encode("KEEP");
  await writeFuseFile(fs, destination, original);
  const args = createCommandArguments([...flags, stdin ? "-" : "in.pdf", ...(flags.includes("-list") ? [] : ["out"])]);
  const controller = new AbortController(); let stdout = "", stderr = "";
  const context = {
    command: "pdfimages", args: args.args, argumentValues: args, fs, cwd: "/", env: {},
    registerCleanup() {},
    signal: controller.signal, stdin: { async *[Symbol.asyncIterator]() { if (stdin) yield input; } },
    stdout: { async write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
  };
  return { context, fs, controller, destination, original, jpeg, get stdout() { return stdout; }, get stderr() { return stderr; } };
}

const modes = [["-list"], ["-png"], ["-tiff"], [], ["-j"]];
it.each(modes.flatMap(flags => [false, true].map(stdin => ({ flags, stdin }))))("shares admission for $flags (stdin=$stdin) and preserves exact output", async ({ flags, stdin }) => {
  const f = await fixture(flags, stdin);
  try {
    for (const maximum of [0, 512, 131072]) {
      const memoryBudget = budget(maximum);
      await expect(createPdfimagesCommand().execute({ ...f.context, memoryBudget })).rejects.toThrow("working-memory");
      expect(memoryBudget.live).toBe(0);
      expect(await readFuseFile(f.fs, f.destination)).toEqual(f.original);
      expect(await readFuseDirectory(f.fs, "/tmp")).toEqual([]);
    }
    const memoryBudget = budget(32 * 1024 * 1024);
    expect((await createPdfimagesCommand().execute({ ...f.context, memoryBudget })).exitCode).toBe(0);
    expect(memoryBudget.reservations).toBeGreaterThan(0);
    expect(memoryBudget.peak).toBeGreaterThan(0);
    expect(memoryBudget.live).toBe(0);
    expect(f.stderr).toBe("");
    const output = await readFuseFile(f.fs, f.destination), listing = f.stdout;
    if (flags.includes("-j")) expect(output).toEqual(f.jpeg);
    // The caller's budget remains usable; command cleanup must not close it.
    memoryBudget.reserve(32 * 1024 * 1024)();
    expect((await createPdfimagesCommand().execute(f.context)).exitCode).toBe(0);
    expect(await readFuseFile(f.fs, f.destination)).toEqual(output);
    expect(f.stdout).toBe(listing + listing);
    expect(await readFuseDirectory(f.fs, "/tmp")).toEqual([]);
  } finally { await f.fs.destroy(); }
});

it("retires decoder credits between images", async () => {
  const f = await fixture(["-png"], false, 6), memoryBudget = budget(32 * 1024 * 1024);
  try {
    expect((await createPdfimagesCommand().execute({ ...f.context, memoryBudget })).exitCode).toBe(0);
    const first = await readFuseFile(f.fs, f.destination);
    for (let i = 1; i < 6; i++) expect(await readFuseFile(f.fs, `/out-00${i}.png`)).toEqual(first);
    expect(memoryBudget.live).toBe(0);
    expect(await readFuseDirectory(f.fs, "/tmp")).toEqual([]);
  } finally { await f.fs.destroy(); }
});

it.each(["decoder", "encoder", "abort"])("releases earlier admissions when stopped at %s allocation", async phase => {
  const f = await fixture(["-png"]), memory = budget(32 * 1024 * 1024);
  const failure = new Error("shared working-memory limit");
  let decoding = false, opened = false, stopped = false;
  const original = PdfRetainedDecodedImage.open;
  const open = vi.spyOn(PdfRetainedDecodedImage, "open").mockImplementation(async (...args) => {
    decoding = true;
    try { const image = await original.call(PdfRetainedDecodedImage, ...args); opened = true; return image; }
    finally { decoding = false; }
  });
  const rows = vi.spyOn(PdfRetainedDecodedImage.prototype, "rows");
  const memoryBudget = { reserve(bytes: number) {
    if (phase === "encoder" ? opened : decoding) {
      stopped = true;
      if (phase === "abort") f.controller.abort(failure);
      else throw failure;
    }
    return memory.reserve(bytes);
  } };
  try {
    await expect(createPdfimagesCommand().execute({ ...f.context, memoryBudget })).rejects.toThrow(failure.message);
    expect(stopped).toBe(true);
    expect(memory.reservations).toBeGreaterThan(0);
    expect(memory.live).toBe(0);
    // PNG must reserve encoder scratch before starting pixel production.
    expect(rows).not.toHaveBeenCalled();
    expect(await readFuseFile(f.fs, f.destination)).toEqual(f.original);
    expect(await readFuseDirectory(f.fs, "/tmp")).toEqual([]);
  } finally { open.mockRestore(); rows.mockRestore(); await f.fs.destroy(); }
});

it.each(["abort", "write"])("releases shared credits and preserves the destination after late %s failure", async mode => {
  const f = await fixture(["-png"]), memoryBudget = budget(32 * 1024 * 1024);
  const failure = new Error("late output failure"), context = { ...f.context, memoryBudget };
  let writes = 0;
  bindFileOutputBudget(context, sink => ({ async write(bytes) {
    writes++; expect(memoryBudget.live).toBeGreaterThan(0);
    await sink.write(bytes);
    if (mode === "abort") f.controller.abort(failure);
    else throw failure;
  } }));
  try {
    await expect(createPdfimagesCommand().execute(context)).rejects.toBe(failure);
    expect(writes).toBeGreaterThan(0);
    expect(memoryBudget.reservations).toBeGreaterThan(0);
    expect(memoryBudget.live).toBe(0);
    expect(await readFuseFile(f.fs, f.destination)).toEqual(f.original);
    expect(await readFuseDirectory(f.fs, "/tmp")).toEqual([]);
  } finally { await f.fs.destroy(); }
});
