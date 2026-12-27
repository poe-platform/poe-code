import { expect, test } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { PdfDocument, decodePng } from "@poe-code/pdf-ast";
import { createRsvgConvertCommand } from "./index.js";

const drawing = '<svg width="8" height="8"><rect width="8" height="8" fill="red"/></svg>';
async function run(args: string[], source = drawing, env: Record<string, string> = {}, maxInputBytes = 4096) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/theme.css", new TextEncoder().encode("rect { fill: blue }"));
  await writeFuseFile(fs, "/result", new TextEncoder().encode("original"));
  await writeFuseFile(fs, "/input.svg", new TextEncoder().encode(source));
  await writeFuseFile(fs, "/-w6", new TextEncoder().encode(source));
  const stdout: Uint8Array[] = []; let stderr = "";
  const result = await createRsvgConvertCommand({ limits: { maxInputBytes } }).execute({
    command: "rsvg-convert", args: createCommandArguments(args).args, cwd: "/", env, fs,
    signal: new AbortController().signal, stdin: toByteSource(args.includes("input.svg") ? "" : source),
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  return { ...result, stdout, stderr, fs };
}

test.each([["--format=pdf", "--output=result"], ["--format", "pdf", "--output", "result"]])("supports documented format/output syntax %j", async (...args) => {
  const result = await run(args);
  expect(result).toMatchObject({ exitCode: 0, stdout: [], stderr: "" });
  expect(PdfDocument.load(await readFuseFile(result.fs, "/result")).getPage(0).width).toBe(6);
});

test.each(["--version", "-v"])("reports implementation version without reading SVG (%s)", async option => {
  const result = await run([option], "not SVG");
  expect(result).toMatchObject({ exitCode: 0, stderr: "" });
  expect(new TextDecoder().decode(result.stdout[0])).toContain("rsvg-convert");
});

test("loads a user stylesheet from the supplied filesystem", async () => {
  const result = await run(["--stylesheet=theme.css"]);
  expect(result).toMatchObject({ exitCode: 0, stderr: "" });
  expect([...decodePng(result.stdout[0]!).data.slice(0, 4)]).toEqual([0, 0, 255, 255]);
});

test("exports only the requested object and crops to its bounds", async () => {
  const result = await run(["--export-id=chosen"], '<svg width="20" height="20"><rect width="20" height="20" fill="blue"/><g transform="translate(3 4)" fill="red"><rect id="chosen" width="4" height="2"/></g></svg>');
  expect(result).toMatchObject({ exitCode: 0, stderr: "" });
  const image = decodePng(result.stdout[0]!);
  expect([image.width, image.height, ...image.data.slice(0, 4)]).toEqual([4, 2, 255, 0, 0, 255]);
});

const languages = '<svg width="8" height="8"><switch><rect systemLanguage="fr" width="8" height="8" fill="blue"/><rect width="8" height="8" fill="red"/></switch></svg>';
test.each([
  [[], { LANGUAGE: "fr_FR:en" }, [0, 0, 255, 255]],
  [[], { LC_ALL: "fr_FR.UTF-8", LANG: "en_US" }, [0, 0, 255, 255]],
  [[], { LC_MESSAGES: "fr_FR", LANG: "en_US" }, [0, 0, 255, 255]],
  [[], { LANG: "fr_FR.UTF-8" }, [0, 0, 255, 255]],
  [["--accept-language=en"], { LANG: "fr_FR" }, [255, 0, 0, 255]],
  [["-l", "fr-CA,en;q=0.5"], {}, [0, 0, 255, 255]]
] as [string[], Record<string, string>, number[]][])("selects languages from flags and shell environment %j %j", async (args, env, pixel) => {
  const result = await run(args, languages, env);
  expect(result).toMatchObject({ exitCode: 0, stderr: "" });
  expect([...decodePng(result.stdout[0]!).data.slice(0, 4)]).toEqual(pixel);
});

test("uses SOURCE_DATE_EPOCH for reproducible PDF CreationDate", async () => {
  const result = await run(["-f", "pdf"], drawing, { SOURCE_DATE_EPOCH: "946684800" });
  expect(result).toMatchObject({ exitCode: 0, stderr: "" });
  expect(PdfDocument.load(result.stdout[0]!).cos.getInfoString("CreationDate")).toBe("D:20000101000000Z");
});

// librsvg 2.58 and Poppler retain this text in every image-data mode.
test.each(["file", "stdin"])("preserves searchable image/text PDFs from %s", async input => {
  const image = '<image x="10" y="40" width="60" height="30" href="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAQAAAACCAYAAAB/qH1jAAAAFElEQVR4nGP4z8DwH4Sh1H8GdAEABykP8fcOk50AAAAASUVORK5CYII="/>';
  for (const flags of [[], ["--keep-image-data"], ["--no-keep-image-data"]]) {
    for (const body of [image, '<rect x="10" y="40" width="60" height="30"/>']) {
      const source = `<svg width="160" height="80"><text x="10" y="20" font-size="16">Invoice 42</text>${body}</svg>`;
      const result = await run(["-f", "pdf", ...flags, ...(input === "file" ? ["input.svg", "-o", "result"] : [])], source);
      expect(result).toMatchObject({ exitCode: 0, stderr: "" });
      const bytes = input === "file" ? await readFuseFile(result.fs, "/result") : result.stdout[0]!;
      if (input === "file") expect(result.stdout).toEqual([]);
      const page = PdfDocument.load(bytes).getPage(0);
      expect(page.getSize()).toEqual({ width: 120, height: 60 });
      expect(page.extractPage().blocks.flatMap(block => block.lines).map(line => line.text).join(" ")).toBe("Invoice 42");
      expect(new TextDecoder().decode(await readFuseFile(result.fs, "/input.svg"))).toBe(source);
    }
  }
});

test.each([["--export-id=missing"], ["--stylesheet=missing.css"], ["--accept-language=not_a_language"], ["--unlimited"]])("invalid controls %j preserve an existing output", async (...args) => {
  const result = await run([...args, "-o", "result"]);
  expect(result).toMatchObject({ exitCode: 1, stdout: [] });
  expect(result.stderr).toContain("rsvg-convert:");
  expect(new TextDecoder().decode(await readFuseFile(result.fs, "/result"))).toBe("original");
});

test("charges both SVG and stylesheet bytes to the input limit", async () => {
  const result = await run(["-s", "theme.css", "-o", "result"], drawing, {}, new TextEncoder().encode(drawing).length);
  expect(result).toMatchObject({ exitCode: 1, stdout: [] });
  expect(result.stderr.split("\n").filter(Boolean)).toHaveLength(1);
  expect(result.stderr).toContain("input byte limit");
  expect(new TextDecoder().decode(await readFuseFile(result.fs, "/result"))).toBe("original");
});

const rectangle = '<svg width="12" height="8"><rect id="box" width="12" height="8" fill="red"/></svg>';
test.each([
  ["-w", "6", rectangle, 6, 4, [255, 0, 0, 255]],
  ["-h", "4", rectangle, 6, 4, [255, 0, 0, 255]],
  ["-z", "2", rectangle, 24, 16, [255, 0, 0, 255]],
  ["-x", "2", rectangle, 24, 8, [255, 0, 0, 255]],
  ["-y", "2", rectangle, 12, 16, [255, 0, 0, 255]],
  ["-d", "192", '<svg width="0.125in" height="0.125in"><rect width="100%" height="100%" fill="red"/></svg>', 24, 12, [255, 0, 0, 255]],
  ["-p", "192", '<svg width="0.125in" height="0.125in"><rect width="100%" height="100%" fill="red"/></svg>', 12, 24, [255, 0, 0, 255]],
  ["-b", "white", '<svg width="12" height="8"/>', 12, 8, [255, 255, 255, 255]],
  ["-i", "box", '<svg width="12" height="8"><rect id="box" width="3" height="2" fill="red"/></svg>', 3, 2, [255, 0, 0, 255]],
  ["-l", "fr", languages, 8, 8, [0, 0, 255, 255]],
  ["-s", "theme.css", rectangle, 12, 8, [0, 0, 255, 255]],
  ["-f", "png", rectangle, 12, 8, [255, 0, 0, 255]],
  ["-o", "result", rectangle, 12, 8, [255, 0, 0, 255]]
] as const)("accepts attached %s%s and preserves the following input operand", async (option, value, source, width, height, pixel) => {
  const images = [];
  for (const args of [[option, value], [option + value]]) {
    const result = await run([...args, "input.svg"], source);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    if (option === "-o") expect(result.stdout).toEqual([]);
    const image = decodePng(option === "-o" ? await readFuseFile(result.fs, "/result") : result.stdout[0]!);
    expect([image.width, image.height]).toEqual([width, height]);
    expect([...image.data]).toEqual(Array.from({ length: width * height }, () => pixel).flat());
    images.push(image);
  }
  expect(images[1]).toEqual(images[0]);
});

test("accepts attached values when reading SVG from stdin", async () => {
  const result = await run(["-fpng", "-w6"], rectangle);
  expect(result).toMatchObject({ exitCode: 0, stderr: "" });
  const image = decodePng(result.stdout[0]!);
  expect([image.width, image.height]).toEqual([6, 4]);
});

test("treats attached-looking options after -- as input filenames", async () => {
  const result = await run(["--", "-w6"], rectangle);
  expect(result).toMatchObject({ exitCode: 0, stderr: "" });
  const image = decodePng(result.stdout[0]!);
  expect([image.width, image.height]).toEqual([12, 8]);
});

test.each(["-qvalue", "-avalue", "-vvalue", "--width6"])("rejects unknown or valueless attached option %s", async option => {
  const result = await run([option, "input.svg"]);
  expect(result).toMatchObject({ exitCode: 1, stdout: [], stderr: `rsvg-convert: unsupported option ${option}\n` });
});

test.each([["-w"], ["-w", ""], ["--width="]])("preserves missing-value diagnostics for %j", async (...args) => {
  const result = await run(args);
  expect(result).toMatchObject({ exitCode: 1, stdout: [] });
  expect(result.stderr).toContain("missing value for");
});

// Recorded librsvg geometry: outer viewport/ancestor scales do not affect extraction.
test.each([
  ['width="40" height="30" viewBox="0 0 20 15"', ""],
  ['width="40" height="30"', "scale(2 3)"],
  ['width="40" height="30" viewBox="0 0 20 10" preserveAspectRatio="none"', "scale(2 3)"]
])("extracts identity geometry from %s / %s before CLI sizing", async (viewport, transform) => {
  const source = `<svg ${viewport}><g transform="${transform}" fill="red"><rect id="chosen" x="4" y="3" width="8" height="4"/></g></svg>`;
  for (const [args, width, height] of [[[], 8, 4], [["--zoom=2"], 16, 8], [["--width=16"], 16, 8]] as const) {
    const result = await run(["--export-id=chosen", ...args], source);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    const image = decodePng(result.stdout[0]!);
    expect([image.width, image.height]).toEqual([width, height]);
    expect([...image.data]).toEqual(Array.from({ length: width * height }, () => [255, 0, 0, 255]).flat());
  }
});

// librsvg 2.58 renders ordinary/group conditional attributes without selecting a branch.
const shapeFeature = "http://www.w3.org/TR/SVG11/feature#Shape";
const structureFeature = "http://www.w3.org/TR/SVG11/feature#BasicStructure";
for (const placement of ["switch", "ordinary", "group"]) {
  test.each([
    ["", true],
    ['requiredFeatures=""', true],
    [`requiredFeatures="${shapeFeature}"`, true],
    [`requiredFeatures="${structureFeature}"`, true],
    [`requiredFeatures="${shapeFeature} ${structureFeature}"`, true],
    ['requiredFeatures="urn:unsupported"', false],
    [`requiredFeatures="${shapeFeature} urn:unsupported"`, false],
    ['requiredExtensions=""', true],
    ['requiredExtensions="urn:unsupported"', false],
  ] as const)(`${placement} conditional rendering: %s`, async (condition, supported) => {
    const red = `<rect ${placement === "group" ? "" : condition} width="8" height="8" fill="red"/>`;
    const blue = '<rect width="8" height="8" fill="blue"/>';
    const body = placement === "switch" ? `<switch>${red}${blue}</switch>`
      : blue + (placement === "group" ? `<g ${condition}>${red}</g>` : red);
    const result = await run([], `<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8">${body}</svg>`);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    const image = decodePng(result.stdout[0]!);
    expect([image.width, image.height]).toEqual([8, 8]);
    const pixel = placement !== "switch" || supported ? [255, 0, 0, 255] : [0, 0, 255, 255];
    expect([...image.data]).toEqual(Array.from({ length: 64 }, () => pixel).flat());
  });
}
