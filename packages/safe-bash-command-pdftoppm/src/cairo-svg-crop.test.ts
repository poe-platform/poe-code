import { readFileSync } from "node:fs";
import { Resvg } from "@resvg/resvg-js";
import { expect, it } from "vitest";
import { decodePng } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftocairoCommand, runPdftocairoCli, runPdftocairoCliSync } from "./index.js";

// Tiny rectangle-only PDFs and recorded Poppler cropped PNGs; no native tools run in tests.
for (const name of ["direct", "inherited", "rotated", "no-crop"]) {
  const bytes = new Uint8Array(readFileSync(new URL(`./fixtures/svg-crop148-${name}.pdf`, import.meta.url)));
  const expected = decodePng(new Uint8Array(readFileSync(new URL(`./fixtures/svg-crop148-${name}.png`, import.meta.url))));
  function check(svg: Uint8Array) {
    const text = new TextDecoder().decode(svg);
    expect(text).toContain(`width="${expected.width}pt" height="${expected.height}pt"`);
    const actual = decodePng(new Resvg(text, { dpi: 72 }).render().asPng());
    expect([actual.width, actual.height]).toEqual([expected.width, expected.height]);
    expect(Buffer.from(actual.data).equals(Buffer.from(expected.data))).toBe(true);
  }

  for (const run of [runPdftocairoCli, runPdftocairoCliSync]) {
    it(`${run.name} defaults to the visible ${name} box`, async () => {
      const files = new Map([["in.pdf", bytes.slice()]]);
      expect((await run(["-svg", "in.pdf", "out.svg"], files)).exitCode).toBe(0);
      check(files.get("out.svg")!);
      expect(files.get("in.pdf")).toEqual(bytes);
      expect((await run(["-png", "-singlefile", "-r", "72", "in.pdf", "raster"], files)).exitCode).toBe(0);
      const raster = decodePng(files.get("raster.png")!);
      expect([raster.width, raster.height]).toEqual(name === "rotated" ? [120, 160] : [160, 120]);
    });
  }

  it.each([false, true])(`retained ${name} SVG uses the visible box with stdin=%s`, async stdin => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/scratch");
    await writeFuseFile(fs, "/in.pdf", bytes);
    const carrier = createCommandArguments(["-svg", stdin ? "-" : "in.pdf", "out.svg"]);
    const result = await createPdftocairoCommand().execute({
      command: "pdftocairo", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
      signal: new AbortController().signal,
      stdin: (async function* () { if (stdin) for (let at = 0; at < bytes.length; at += 47) yield bytes.slice(at, at + 47); })(),
      stdout: { async write() {} }, stderr: { async write() {} },
    });
    expect(result.exitCode).toBe(0);
    check(await readFuseFile(fs, "/out.svg"));
    expect(await readFuseFile(fs, "/in.pdf")).toEqual(bytes);
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  });
}
