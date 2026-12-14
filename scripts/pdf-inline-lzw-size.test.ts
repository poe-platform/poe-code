import { readFileSync } from "node:fs";
import { findPackageJSON } from "node:module";
import { dirname, join } from "node:path";
import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { PdfDocument, cosStream, dictSet } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createPdfimagesCommand, runPdfimagesCli, runPdfimagesCliSync } from "../packages/safe-bash-command-pdfimages/src/index.js";

const { createCommandArguments }: typeof import("safe-bash-contracts/command") = await import(
  join(dirname(findPackageJSON("safe-bash-contracts", new URL("../packages/safe-bash-command-pdfimages/src/index.ts", import.meta.url))!), "dist/command.js"));

// Explicit codes keep the bit boundaries independent of the production encoder.
function pack(codes: number[], earlyChange: number): Uint8Array {
  let width = 9, next = 257, bits = "";
  for (const code of codes) {
    bits += code.toString(2).padStart(width, "0");
    if (code === 256) { width = 9; next = 257; }
    else if (code !== 257 && next < 4096 && ++next + earlyChange === 1 << width && width < 12) width++;
  }
  bits = bits.padEnd(Math.ceil(bits.length / 8) * 8, "0");
  return Uint8Array.from({ length: bits.length / 8 }, (_, i) => parseInt(bits.slice(i * 8, i * 8 + 8), 2));
}

function pdf(width: number, height: number, bytes: Uint8Array, parameters: string, bits = 8): Uint8Array {
  const doc = PdfDocument.create(), page = doc.addPage([100, 100]);
  const prefix = new TextEncoder().encode(`q 72 0 0 72 0 0 cm BI /W ${width} /H ${height} /CS /G /BPC ${bits} ${parameters} ID `);
  const suffix = new TextEncoder().encode(" EI Q"), content = new Uint8Array(prefix.length + bytes.length + suffix.length);
  content.set(prefix); content.set(bytes, prefix.length); content.set(suffix, prefix.length + bytes.length);
  dictSet(page.pageDict, "Contents", doc.cos.allocateObject(cosStream(content, { compress: false })));
  return doc.save();
}

// Poppler's recorded consumed sizes; seven literals end exactly on a byte boundary.
const cases = [
  ...[[1, 3], [2, 4], [3, 5], [5, 7], [7, 9], [8, 11], [22, 26]].map(([width, size]) => ({
    name: `${width} literals`, width: width!, height: 1, codes: [256, ...Array<number>(width!).fill(0), 257], size: size!,
  })),
  { name: "multirow", width: 3, height: 3, codes: [256, ...Array<number>(9).fill(0), 257], size: 12 },
  { name: "padded one-bit rows", width: 3, height: 3, bits: 1, codes: [256, 0, 0, 0, 257], size: 5 },
  { name: "PNG predictor rows", width: 3, height: 3, predictor: 12, codes: [256, ...Array<number>(12).fill(0), 257], size: 15 },
  { name: "TIFF predictor rows", width: 3, height: 3, predictor: 2, codes: [256, ...Array<number>(9).fill(0), 257], size: 12 },
  { name: "dictionary phrase", width: 3, height: 1, codes: [256, 0, 258, 257], size: 4 },
  { name: "partial dictionary phrase", width: 2, height: 1, codes: [256, 0, 258, 257], size: 4 },
  { name: "clear dictionary", width: 4, height: 1, codes: [256, 0, 258, 256, 0, 257], size: 6 },
  ...[0, 1].flatMap(earlyChange => [260, 800, 1900, 3900].map(width => ({
    name: `${width} literals, EarlyChange ${earlyChange}`, width, height: 1, earlyChange,
    codes: [256, ...Array<number>(width).fill(0), 257],
    size: {260: 295, 800: 974, 1900: 2500, 3900: 5500}[width]!,
  }))),
];

for (const mode of ["sync", "async", "retained"] as const) {
  it.each(cases)(`${mode} lists LZW consumed bytes for $name and preserves extraction`, async fixture => {
    const { width, height, codes, size } = fixture;
    const earlyChange = "earlyChange" in fixture ? fixture.earlyChange : 1;
    const bits = "bits" in fixture ? fixture.bits : 8;
    const predictor = "predictor" in fixture ? `/Predictor ${fixture.predictor} /Columns ${width}` : "";
    const input = pdf(width, height, pack(codes, earlyChange), `/F [/LZWDecode] /DP [<< /EarlyChange ${earlyChange} ${predictor} >>]`, bits);
    const original = input.slice(), files = new Map([["in.pdf", input]]);
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/tmp");
    await writeFuseFile(fs, "/in.pdf", input);
    async function run(argv: string[]) {
      if (mode === "sync") return runPdfimagesCliSync(argv, files);
      if (mode === "async") return runPdfimagesCli(argv, files);
      let stdout = "", stderr = "";
      const args = createCommandArguments(argv);
      const { exitCode } = await createPdfimagesCommand().execute({
        command: "pdfimages", args: args.args, argumentValues: args, cwd: "/", env: {}, fs,
        stdin: (async function* () {})(), signal: new AbortController().signal,
        stdout: { write: async bytes => { stdout += new TextDecoder().decode(bytes); } },
        stderr: { write: async bytes => { stderr += new TextDecoder().decode(bytes); } },
      });
      return { exitCode, stdout, stderr };
    }
    const result = await run(["-list", "in.pdf"]);
    expect(result.exitCode).toBe(0); expect(result.stderr).toBe("");
    const ratio = Math.round(100 * size / Math.floor(width * height * bits / 8));
    expect(result.stdout.split("\n")[2]).toBe(
      `   1     0 image   ${String(width).padStart(5)} ${String(height).padStart(5)}  gray    1 ${String(bits).padStart(3)}  image  no   [inline]   ${String(width).padStart(5)} ${String(height).padStart(5)} ${`${size}B`.padStart(5)} ${`${ratio}%`.padStart(4)}`,
    );
    expect(await run(["in.pdf", "image"])).toEqual({ exitCode: 0, stdout: "", stderr: "" });
    const name = bits === 1 ? "image-000.pbm" : "image-000.ppm";
    const extracted = mode === "retained" ? await readFuseFile(fs, `/${name}`) : files.get(name)!;
    const header = new TextEncoder().encode(`${bits === 1 ? "P4" : "P6"}\n${width} ${height}\n${bits === 1 ? "" : "255\n"}`);
    const expected = new Uint8Array(header.length + height * (bits === 1 ? Math.ceil(width / 8) : width * 3)); expected.set(header);
    if (bits === 1) expected.fill(224, header.length);
    expect(extracted).toEqual(expected);
    expect(input).toEqual(original);
    expect(await readFuseFile(fs, "/in.pdf")).toEqual(original);
  });
}

it("matches the recorded Poppler listing and pixels of the maintained inline LZW fixture", async () => {
  const input = new Uint8Array(readFileSync(new URL("../packages/safe-bash-e2e/fixtures/inline-lzw.pdf", import.meta.url)));
  const original = input.slice(), files = new Map([["in.pdf", input]]);
  const result = await runPdfimagesCli(["-list", "in.pdf"], files);
  expect(result).toEqual({ exitCode: 0, stderr: "", stdout:
    "page   num  type   width height color comp bpc  enc interp  object ID x-ppi y-ppi size ratio\n" +
    "--------------------------------------------------------------------------------------------\n" +
    "   1     0 image      22     1  gray    1   8  image  no   [inline]     132    10   26B 118%\n" +
    "   1     1 image      22     1  gray    1   8  image  no   [inline]     218     9   26B 118%\n" });
  expect(await runPdfimagesCli(["in.pdf", "image"], files)).toEqual({exitCode: 0, stdout: "", stderr: ""});
  for (const name of ["image-000.ppm", "image-001.ppm"]) expect(createHash("sha256").update(files.get(name)!).digest("hex"))
    .toBe("e7afb3b5beb8fc3c1274293fd8bc30a63fa9df14d4bba4026e1e32e591fc8286");
  expect(input).toEqual(original);
});
