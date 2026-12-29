import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, test } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { PdfDocument, decodePng } from "@poe-code/pdf-ast";
import { registerYieldCheckpoint } from "safe-bash-contracts/yield";
import { createRsvgConvertCommand, type RsvgConvertCommandsOptions } from "./index.js";

const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8" fill="red"/></svg>';
async function run(source: string, args: string[] = [], options: RsvgConvertCommandsOptions = {}, signal = new AbortController().signal) {
  const fs = createMemoryFuseFileSystem(); const chunks: Uint8Array[] = []; let stderr = "";
  await writeFuseFile(fs, "/-drawing.svg", new TextEncoder().encode(source));
  const result = await createRsvgConvertCommand(options).execute({ command: "rsvg-convert", args: createCommandArguments(args).args,
    cwd: "/", env: {}, fs:fs, signal, stdin: toByteSource(source),
    stdout: { async write(bytes) { chunks.push(bytes.slice()); } }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
  return { ...result, chunks, stderr, fs };
}

test.each([["-f"], ["-f", "jpeg"], ["-o"], ["--unknown"], ["a", "b"]])("rejects invalid invocation %j", async (...args) => {
  expect(await run(svg, args)).toMatchObject({ exitCode: 1, chunks: [] });
});

test("reads a dash-prefixed VFS input after -- and writes a PDF file", async () => {
  const result = await run(svg, ["--format", "pdf", "--output", "drawing.pdf", "--", "-drawing.svg"]);
  expect(result).toMatchObject({ exitCode: 0, chunks: [], stderr: "" });
  const page = PdfDocument.load(await readFuseFile(result.fs, "/drawing.pdf")).getPage(0);
  expect(page.width).toBe(6);
  expect(page.height).toBe(6);
});

test("PNG output contains drawn pixels, not an empty placeholder", async () => {
  const result = await run(svg);
  expect(result.exitCode).toBe(0);
  const image = decodePng(result.chunks[0]!);
  expect(image.width).toBe(8);
  expect(image.height).toBe(8);
  expect([...image.data.slice(0, 4)]).toEqual([255, 0, 0, 255]);
});

test("namespace errors do not create output and foreign attributes do not alter pixels", async () => {
  const invalid = await run('<svg xmlns="urn:foreign" width="8" height="8"/>', ["-o", "invalid.png"]);
  expect(invalid).toMatchObject({ exitCode: 1, chunks: [] });
  expect(invalid.stderr).toContain("Expected SVG document");
  await expect(readFuseFile(invalid.fs, "/invalid.png")).rejects.toThrow();
  const result = await run('<svg xmlns:f="urn:foreign" width="8" height="8"><rect width="8" height="8" fill="red" f:fill="blue"/><f:rect width="8" height="8" fill="green"/></svg>');
  expect(result).toMatchObject({ exitCode: 0, stderr: "" });
  expect(result.chunks).toEqual((await run(svg)).chunks);
});

test.each(["red", "white"])("PNG preserves uncovered transparency and painted %s pixels", async fill => {
  const result = await run(`<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect x="4" y="4" width="8" height="8" fill="${fill}"/></svg>`);
  expect(result).toMatchObject({ exitCode: 0, stderr: "" });
  const image = decodePng(result.chunks[0]!);
  expect([image.width, image.height]).toEqual([16, 16]);
  const painted = fill === "red" ? [255, 0, 0, 255] : [255, 255, 255, 255];
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 16; x++) {
      const offset = (y * 16 + x) * 4;
      expect([...image.data.slice(offset, offset + 4)], `pixel (${x},${y})`).toEqual(
        x >= 4 && x < 12 && y >= 4 && y < 12 ? painted : [0, 0, 0, 0]
      );
    }
  }
});

test("rejects malformed SVG, limits, and preserves cancellation identity", async () => {
  expect(await run("<svg><bad>")).toMatchObject({ exitCode: 1, chunks: [] });
  expect(await run(svg, [], { limits: { maxNodes: 0 } })).toMatchObject({ exitCode: 1, chunks: [] });
  expect(await run(svg, [], { limits: { maxPixels: 1 } })).toMatchObject({ exitCode: 1, chunks: [] });
  const controller = new AbortController(); const reason = new Error("stop SVG");
  registerYieldCheckpoint(controller.signal, () => controller.abort(reason));
  await expect(run(svg, [], {}, controller.signal)).rejects.toBe(reason);
});

test.each(["pdf", "png"])("converts SVG stdin into %s output", async format => {
  const fs = createMemoryFuseFileSystem(); let output = new Uint8Array();
  const result = await createRsvgConvertCommand().execute({ command: "rsvg-convert", args: createCommandArguments(["-f", format]).args,
    cwd: "/", env: {}, fs:fs, signal: new AbortController().signal,
    stdin: toByteSource('<svg xmlns="http://www.w3.org/2000/svg" width="96" height="48"><rect width="96" height="48" fill="blue"/></svg>'),
    stdout: { async write(bytes) { output = new Uint8Array([...output, ...bytes]); } }, stderr: { async write() {} } });
  expect(result.exitCode).toBe(0);
  if (format === "pdf") expect(PdfDocument.load(output).getPage(0).width).toBe(72);
  else expect(decodePng(output).width).toBe(96);
});

test("converts styled spans and stroked text through the shared engine", async () => {
  const source = '<svg width="100" height="40"><style>.label { font-family:monospace; font-weight:bold }</style><text class="label" x="10" y="25" fill="none" stroke="red">A<tspan dx="2">B</tspan></text></svg>';
  const result = await run(source, ["-f", "pdf", "-o", "text.pdf"]);
  expect(result).toMatchObject({ exitCode: 0, chunks: [], stderr: "" });
  const glyphs = PdfDocument.load(await readFuseFile(result.fs, "/text.pdf")).getPage(0).evaluateDisplayList().glyphs;
  expect(glyphs.map(g => g.unicode).join("")).toBe("AB");
  expect(glyphs[0]).toMatchObject({ fontName: "Courier-Bold", renderMode: 1 });
  const png = await run(source);
  expect(png).toMatchObject({ exitCode: 0, stderr: "" });
  const image = decodePng(png.chunks[0]!);
  expect(image.data.some((value, index) => index % 4 === 0 && value === 255 && image.data[index + 3]! > 0)).toBe(true);
});

test("accepts sizing controls with long, short and equals syntax", async () => {
  const result = await run(svg, ["--width=12", "-h", "6", "-a", "--page-width=16", "--page-height", "10", "--left=2", "--top", "1", "-b", "white", "-o", "sized.png"]);
  expect(result).toMatchObject({ exitCode: 0, chunks: [], stderr: "" });
  const image = decodePng(await readFuseFile(result.fs, "/sized.png"));
  expect([image.width, image.height]).toEqual([16, 10]);
  expect([...image.data.slice(0, 4)]).toEqual([255, 255, 255, 255]);
  const offset = (1 * 16 + 2) * 4;
  expect([...image.data.slice(offset, offset + 4)]).toEqual([255, 0, 0, 255]);
});

test("passes per-axis DPI and zoom into the engine", async () => {
  const result = await run('<svg width="1in" height="1in"/>', ["-d", "10", "--dpi-y=20", "-x", "2", "--y-zoom=3"]);
  expect(result).toMatchObject({ exitCode: 0, stderr: "" });
  const image = decodePng(result.chunks[0]!);
  expect([image.width, image.height]).toEqual([20, 60]);
});

test.each([["--width"], ["--zoom=0"], ["--dpi-x=NaN"], ["--page-width=10"], ["-z", "2", "-x", "2"], ["--width=100", "--height=100"]])("invalid sizing %j leaves output untouched", async (...args) => {
  const result = await run(svg, [...args, "-o", "-drawing.svg"], { limits: { maxPixels: 100 } });
  expect(result).toMatchObject({ exitCode: 1, chunks: [] });
  expect(result.stderr).toContain("rsvg-convert:");
  expect(new TextDecoder().decode(await readFuseFile(result.fs, "/-drawing.svg"))).toBe(svg);
});

// librsvg's documented output formats and multipage document contract.
test.each(["ps", "eps", "svg"])("renders painted %s output", async format => {
  const result = await run(svg, ["-f", format]);
  expect(result).toMatchObject({ exitCode: 0, stderr: "" });
  const output = new TextDecoder().decode(result.chunks[0]);
  if (format === "svg") {
    expect(output).toContain("<svg");
    expect(output).toContain("<path");
  } else {
    expect(output).toContain(format === "eps" ? "%!PS-Adobe-3.0 EPSF-3.0" : "%!PS-Adobe-3.0");
    expect(output).toContain("1 0 0 setrgbcolor");
    expect(output).toContain("%%BoundingBox: 0 0 6 6");
  }
});

test.each(["pdf", "ps", "eps"])("assembles two SVG inputs into %s pages", async format => {
  const result = await run(svg, ["-f", format, "-o", "pages", "--", "-drawing.svg", "-drawing.svg"]);
  expect(result).toMatchObject({ exitCode: 0, stderr: "", chunks: [] });
  const bytes = await readFuseFile(result.fs, "/pages");
  if (format === "pdf") {
    const doc = PdfDocument.load(bytes);
    expect(doc.pageCount).toBe(2);
    expect(doc.getPages().map(page => page.width)).toEqual([6, 6]);
  } else {
    const output = new TextDecoder().decode(bytes);
    expect(output).toContain("%%Pages: 2");
    expect(output).toContain("%%Page: 2 2");
  }
});

test.each(["png", "svg"])("rejects multiple inputs for %s without writing output", async format => {
  const result = await run(svg, ["-f", format, "-o", "pages", "--", "-drawing.svg", "-drawing.svg"]);
  expect(result).toMatchObject({ exitCode: 1, chunks: [] });
  await expect(readFuseFile(result.fs, "/pages")).rejects.toThrow();
});

test("charges all input documents against one byte budget", async () => {
  const result = await run(svg, ["-f", "pdf", "--", "-drawing.svg", "-drawing.svg"], { limits: { maxInputBytes: new TextEncoder().encode(svg).length } });
  expect(result).toMatchObject({ exitCode: 1, chunks: [] });
  expect(result.stderr).toContain("rsvg-convert: EFBIG: command input byte limit exceeded");
});

// Standalone execute() reports ordinary failures just like renderer diagnostics.
test.each(["stdin", "file"])("reports input-byte limits for %s without replacing output", async input => {
  const args = input === "file" ? ["--", "-drawing.svg"] : [];
  const result = await run(svg, ["-o", "-drawing.svg", ...args], { limits: { maxInputBytes: 1 } });
  expect(result).toMatchObject({ exitCode: 1, chunks: [] });
  expect(result.stderr).toContain("rsvg-convert: ");
  expect(result.stderr).toContain("EFBIG");
  expect(new TextDecoder().decode(await readFuseFile(result.fs, "/-drawing.svg"))).toBe(svg);
});

test.each([
  ["missing input", ["missing.svg", "-o", "-drawing.svg"]],
  ["missing output directory", ["-o", "/missing/drawing.png"]],
])("reports %s as a command failure", async (_name, args) => {
  const result = await run(svg, args);
  expect(result).toMatchObject({ exitCode: 1, chunks: [] });
  expect(result.stderr).toContain("rsvg-convert: ");
  expect(result.stderr).toContain("ENOENT");
  expect(new TextDecoder().decode(await readFuseFile(result.fs, "/-drawing.svg"))).toBe(svg);
});

test.each(["stdin", "stdout"])("reports a failing %s stream", async stream => {
  const failure = new Error(`${stream} unavailable`);
  let stdout = ""; let stderr = "";
  const result = await createRsvgConvertCommand().execute({
    command: "rsvg-convert", args: [], cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), signal: new AbortController().signal,
    stdin: stream === "stdin" ? { [Symbol.asyncIterator]() { return { async next() { throw failure; } }; } } : toByteSource(svg),
    stdout: { async write(bytes) { if (stream === "stdout") throw failure; stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  expect(result).toEqual({ exitCode: 1 });
  expect(stdout).toBe("");
  expect(stderr).toBe(`rsvg-convert: ${failure.message}\n`);
});

test("restores a visible child of a hidden group through the pinned engine", async () => {
  const source = '<svg width="12" height="4"><g visibility="hidden"><rect width="4" height="4"/><rect x="4" width="4" height="4" visibility="visible" fill="red"/></g><g display="none"><rect x="8" width="4" height="4" visibility="visible"/></g></svg>';
  const result = await run(source, ["-o", "visible.png", "--", "-drawing.svg"]);
  expect(result).toMatchObject({ exitCode: 0, chunks: [], stderr: "" });
  const image = decodePng(await readFuseFile(result.fs, "/visible.png"));
  expect([image.width, image.height]).toEqual([12, 4]);
  expect([...image.data.slice(4, 8)]).toEqual([0, 0, 0, 0]);
  expect([...image.data.slice(20, 24)]).toEqual([255, 0, 0, 255]);
  expect([...image.data.slice(36, 40)]).toEqual([0, 0, 0, 0]);
  expect(new TextDecoder().decode(await readFuseFile(result.fs, "/-drawing.svg"))).toBe(source);
});

test("converts font-relative geometry with the pinned SVG engine", async () => {
  const source = '<svg width="4em" height="2em" font-size="8"><rect x="25%" y="25%" width="2em" height="1em" fill="red"/></svg>';
  const result = await run(source, ["-o", "relative.png"]);
  expect(result).toMatchObject({ exitCode: 0, chunks: [], stderr: "" });
  const image = decodePng(await readFuseFile(result.fs, "/relative.png"));
  expect([image.width, image.height]).toEqual([32, 16]);
  expect([...image.data.slice(0, 4)]).toEqual([0, 0, 0, 0]);
  const offset = (6 * image.width + 12) * 4;
  expect([...image.data.slice(offset, offset + 4)]).toEqual([255, 0, 0, 255]);
  expect(new TextDecoder().decode(await readFuseFile(result.fs, "/-drawing.svg"))).toBe(source);
});

test("rejects oversized single elements without replacing the output file", async () => {
  const source = '<svg width="8" height="8"><text>' + 'x'.repeat(65_537) + '</text></svg>';
  const result = await run(source, ["-f", "pdf", "-o", "/-drawing.svg"], { limits: { maxElementBytes: 65_536 } });
  expect(result).toMatchObject({ exitCode: 1, chunks: [], stderr: "rsvg-convert: SVG element byte limit exceeded\n" });
  expect(new TextDecoder().decode(await readFuseFile(result.fs, "/-drawing.svg"))).toBe(source);
});


test.each([undefined, Infinity])("renders deep artwork with long elements and %s limits", async limit => {
  const source = '<svg width="8" height="8">' + '<g>'.repeat(130) + '<path fill="red" opacity="0.5" d="M0 0H8V8H0Z' + ' '.repeat(65_537) + '"/>' + '</g>'.repeat(130) + '</svg>';
  const options = limit === undefined ? {} : { limits: { maxInputBytes: limit, maxElementBytes: limit, maxNodes: limit, maxPixels: limit } };
  const result = await run(source, [], options);
  expect(result).toMatchObject({ exitCode: 0, stderr: "" });
  const image = decodePng(result.chunks[0]!);
  expect([image.width, image.height, ...image.data.slice(0, 4)]).toEqual([8, 8, 255, 0, 0, 128]);
});
