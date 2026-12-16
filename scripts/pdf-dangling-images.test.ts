import { readFileSync } from "node:fs";
import { findPackageJSON } from "node:module";
import { dirname, join } from "node:path";
import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfMemoryBudget } from "../packages/pdf-ast/src/index.js";
import { trackAnonymousFiles } from "../packages/pdf-ast/testing/fuse.js";

for (const command of ["pdfimages", "pdfinfo"]) {
  const dependency = findPackageJSON("@poe-code/pdf-ast", new URL(`../packages/safe-bash-command-${command}/src/index.ts`, import.meta.url))!;
  vi.doMock(join(dirname(dependency), "dist/index.js"), () => import("../packages/pdf-ast/src/index.js"));
}
const { createPdfimagesCommand } = await import("../packages/safe-bash-command-pdfimages/src/index.js");
const { createPdfinfoCommand } = await import("../packages/safe-bash-command-pdfinfo/src/index.js");

it.each(["dangling-image", "font-resources/clean", "font-resources/fontless"])("reports %s image inventory while preserving metadata, input and scratch", async fixture => {
  const input = new Uint8Array(readFileSync(new URL(`../packages/pdf-ast/src/fixtures/${fixture}.pdf`, import.meta.url)));
  const original = input.slice();
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch");
  const live = trackAnonymousFiles(fs);
  const memoryBudget = new PdfMemoryBudget(128 * 1024 * 1024);
  await writeFuseFile(fs, "/in.pdf", input);
  const seed = new TextEncoder().encode("unrelated file");
  await writeFuseFile(fs, "/seed", seed);
  try {
    for (const command of [createPdfimagesCommand(), createPdfinfoCommand()]) {
      let stdout = "", stderr = "";
      const result = await command.execute({
        command: command.name, args: command.name === "pdfimages" ? ["-list", "in.pdf"] : ["in.pdf"],
        cwd: "/", env: { TMPDIR: "/scratch" }, fs, memoryBudget,
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      if (command.name === "pdfimages" && fixture === "dangling-image") {
        expect(result.exitCode).toBe(1);
        expect(stderr).toContain("Cannot resolve XObject 'Im1' on page 1");
        expect(stdout).toBe("");
      } else {
        expect(result.exitCode, stderr).toBe(0);
        expect(stderr).toBe("");
        if (command.name === "pdfinfo") expect(stdout).toContain("100 x 80 pts");
        else {
          const rows = stdout.trimEnd().split("\n").slice(2);
          expect(rows).toHaveLength(fixture === "font-resources/clean" ? 1 : 0);
          if (rows.length) expect(rows[0]).toBe("   1     0 image       1     1  rgb     3   8  image  no         5  0     6     6    3B 100%");
        }
      }
      expect(memoryBudget.liveBytes).toBe(0);
      expect(live.size).toBe(0);
      expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
      expect(await readFuseFile(fs, "/in.pdf")).toEqual(original);
      expect(await readFuseFile(fs, "/seed")).toEqual(seed);
      expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(["in.pdf", "scratch", "seed"]);
    }
    expect(input).toEqual(original);
  } finally { await fs.destroy(); }
});

it.each(["retained", "buffered"].flatMap(mode => ["On", "default", "sole"].map(state => ({ mode, state }))))("$mode extracts $state appearances with placed PPI and skips pattern/glyph programs", async ({ mode, state }) => {
  const { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosStream, dictSet } = await import("../packages/pdf-ast/src/index.js");
  const { runPdfimagesCliSync } = await import("../packages/safe-bash-command-pdfimages/src/index.js");
  const doc = PdfDocument.create(), page = doc.addPage([100, 100]);
  const image = doc.embedRgbImage(1, 1, new Uint8Array([10, 20, 30]));
  const resources = cosDict({ XObject: cosDict({ I: image.xobjectRef }) });
  const numbers = (values: number[]) => cosArray(values.map(value => cosNumber(value)));
  const stream = (content: string) => doc.cos.allocateObject(cosStream(cosDict({
    Subtype: cosName("Form"), BBox: numbers([0, 0, 10, 10]), Resources: resources,
  }), new TextEncoder().encode(content)));
  const selected = stream("10 0 0 10 0 0 cm /I Do");
  dictSet(page.pageDict, "Resources", cosDict({
    XObject: cosDict({ I: image.xobjectRef }), Pattern: cosDict({ Unused: stream("/I Do") }),
    Font: cosDict({ F: cosDict({ Subtype: cosName("Type3"), CharProcs: cosDict({ A: stream("/I Do") }) }) }),
  }));
  page.setRawContentStream("q 4 0 0 4 0 0 cm /I Do Q 99 0 0 99 0 0 cm");
  const annotation = cosDict({
    Subtype: cosName("Stamp"), Rect: numbers([20, 30, 40, 60]),
    AP: cosDict({ N: cosDict({ On: selected, ...(state === "sole" ? {} : { Off: state === "default" ? selected : stream("/I Do") }) }), R: stream("/I Do") }),
  });
  if (state === "On") dictSet(annotation, "AS", cosName("On"));
  dictSet(page.pageDict, "Annots", cosArray([annotation]));
  const input = doc.save(), original = input.slice(), files = new Map([["in.pdf", input]]);
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
  const live = trackAnonymousFiles(fs), memoryBudget = new PdfMemoryBudget(32 * 1024 * 1024);
  async function run(args: string[]) {
    if (mode === "buffered") return runPdfimagesCliSync(args, files);
    let stdout = "", stderr = "";
    const result = await createPdfimagesCommand().execute({
      command: "pdfimages", args, fs, cwd: "/", env: { TMPDIR: "/scratch" }, memoryBudget,
      signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    expect(live.size).toBe(0); expect(memoryBudget.liveBytes).toBe(0);
    return { ...result, stdout, stderr };
  }
  try {
    const listing = await run(["-list", "in.pdf"]);
    expect(listing.exitCode).toBe(0); expect(listing.stderr).toBe("");
    const rows = listing.stdout.trimEnd().split("\n").slice(2).map(line => line.trim().split(/\s+/));
    expect(rows.map(row => [row[1], row[12], row[13]])).toEqual([["0", "18", "18"], ["1", "4", "2"]]);
    expect(await run(["-print-filenames", "in.pdf", "image"])).toEqual({ exitCode: 0, stdout: "image-000.ppm\nimage-001.ppm\n", stderr: "" });
    const expected = new Uint8Array([...new TextEncoder().encode("P6\n1 1\n255\n"), 10, 20, 30]);
    for (const name of ["image-000.ppm", "image-001.ppm"]) {
      expect(mode === "retained" ? await readFuseFile(fs, `/${name}`) : files.get(name)).toEqual(expected);
    }
    expect(mode === "retained" ? (await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort() : [...files.keys()].sort())
      .toEqual(["image-000.ppm", "image-001.ppm", "in.pdf", ...(mode === "retained" ? ["scratch"] : [])]);
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    expect(await readFuseFile(fs, "/in.pdf")).toEqual(original); expect(input).toEqual(original);
  } finally { await fs.destroy(); }
});
