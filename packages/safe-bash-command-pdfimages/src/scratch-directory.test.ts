import { expect, it } from "vitest";
import { decodePng, PdfDocument, PdfMemoryBudget } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { bindFileOutputBudget } from "safe-bash-contracts/filesystem-output-budget";
import { createPdfimagesCommand } from "./index.js";

it.each(["-list", "-png"].flatMap(flag => [false, true].map(stdin => ({ flag, stdin }))))(
  "uses a root-only filesystem for $flag (stdin=$stdin)", async ({ flag, stdin }) => {
    const doc = PdfDocument.create();
    doc.addPage([1, 1]).drawImage(doc.embedRgbImage(1, 1, Uint8Array.of(255, 0, 0)), { x: 0, y: 0, width: 1, height: 1 });
    const input = doc.save(), fs = createMemoryFuseFileSystem();
    if (!stdin) await writeFuseFile(fs, "/image.pdf", input);
    const args = createCommandArguments([flag, stdin ? "-" : "image.pdf", ...(flag === "-list" ? [] : ["out"])]);
    const memoryBudget = new PdfMemoryBudget(8 * 1024 * 1024);
    let stdout = "", stderr = "";
    const result = await createPdfimagesCommand({ limits: { maxInputBytes: input.length } }).execute({
      command: "pdfimages", args: args.args, argumentValues: args, cwd: "/", env: {}, fs, memoryBudget,
      stdin: (async function* () { if (stdin) yield input; })(), signal: new AbortController().signal,
      stdout: { write: async bytes => { stdout += new TextDecoder().decode(bytes); } },
      stderr: { write: async bytes => { stderr += new TextDecoder().decode(bytes); } },
    });
    expect(result.exitCode).toBe(0);
    expect(stderr).toBe("");
    if (flag === "-list") {
      expect(stdout.split("\n")[2]).toBe("   1     0 image       1     1  rgb     3   8  image  no         6  0    72    72   11B 367%");
    } else {
      const bitmap = decodePng(await readFuseFile(fs, "/out-000.png"));
      expect([bitmap.width, bitmap.height, [...bitmap.data]]).toEqual([1, 1, [255, 0, 0, 255]]);
    }
    expect(memoryBudget.liveBytes).toBe(0);
    expect(await readFuseDirectory(fs, "/tmp")).toEqual([]);
    expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort())
      .toEqual([...(stdin ? [] : ["image.pdf"]), ...(flag === "-png" ? ["out-000.png"] : []), "tmp"]);
  }
);

it.each([undefined, "scratch"])("preserves outputs and cleans scratch after cancellation (TMPDIR=%s)", async tmpdir => {
  const doc = PdfDocument.create();
  doc.addPage([1, 1]).drawImage(doc.embedRgbImage(1, 1, Uint8Array.of(255, 0, 0)), { x: 0, y: 0, width: 1, height: 1 });
  const fs = createMemoryFuseFileSystem(), original = new TextEncoder().encode("original");
  if (tmpdir) await mkdirFusePath(fs, `/${tmpdir}`);
  await writeFuseFile(fs, "/image.pdf", doc.save());
  await writeFuseFile(fs, "/out-000.png", original);
  const args = createCommandArguments(["-png", "image.pdf", "out"]);
  const controller = new AbortController(), failure = new Error("cancel output");
  const memoryBudget = new PdfMemoryBudget(8 * 1024 * 1024);
  const context = {
    command: "pdfimages", args: args.args, argumentValues: args, cwd: "/", env: tmpdir ? { TMPDIR: tmpdir } : {}, fs, memoryBudget,
    stdin: (async function* () {})(), signal: controller.signal, registerCleanup() {},
    stdout: { write: async () => {} }, stderr: { write: async () => {} },
  };
  bindFileOutputBudget(context, sink => ({ async write(bytes) { await sink.write(bytes); controller.abort(failure); } }));
  await expect(createPdfimagesCommand().execute(context)).rejects.toBe(failure);
  expect(await readFuseFile(fs, "/out-000.png")).toEqual(original);
  expect(memoryBudget.liveBytes).toBe(0);
  expect(await readFuseDirectory(fs, `/${tmpdir || "tmp"}`)).toEqual([]);
  expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort())
    .toEqual(["image.pdf", "out-000.png", tmpdir || "tmp"]);
});

it("does not replace a missing explicitly configured scratch directory with the default", async () => {
  const doc = PdfDocument.create();
  doc.addPage([1, 1]).drawImage(doc.embedRgbImage(1, 1, Uint8Array.of(255, 0, 0)), { x: 0, y: 0, width: 1, height: 1 });
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/image.pdf", doc.save());
  const args = createCommandArguments(["-list", "image.pdf"]);
  await expect(createPdfimagesCommand().execute({
    command: "pdfimages", args: args.args, argumentValues: args, cwd: "/", env: { TMPDIR: "/missing" }, fs,
    stdin: (async function* () {})(), signal: new AbortController().signal,
    stdout: { write: async () => {} }, stderr: { write: async () => {} },
  })).rejects.toMatchObject({ code: "ENOENT", path: "/missing" });
  expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name))).toEqual(["image.pdf"]);
});
