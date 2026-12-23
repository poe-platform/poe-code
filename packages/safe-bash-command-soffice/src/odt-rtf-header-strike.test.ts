import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeFileCli} from "./index.js";
import {rtfTextSteps} from "./rtf-text.js";
import reference from "./fixtures/odt-rtf-header-strike.json" with {type: "json"};

async function convert(input: Uint8Array, format: "rtf" | "pdf", source = "odt") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, `/input.${source}`, input);
    const args = ["--headless", "--convert-to", format, "--outdir", "/output", `/input.${source}`];
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
    const result = source === "odt" ? await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io})
      : await runSofficeFileCli(args, {filesystem: fs, ...io});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, `/input.${source}`), input);
    assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => new TextDecoder().decode(entry.name)), [`input.${format}`]);
    return await readFuseFile(fs, `/output/input.${format}`);
  } finally {await fs.destroy();}
}

function strikes(bytes: Uint8Array) {
  const parser = rtfTextSteps(bytes.length, true), groups = new Map<number, number>(), colors = new Map<number, number>();
  const actual: Record<string, [string, boolean | "double"][]> = {header: [], footer: [], body: []};
  let story = "body", step = parser.next();
  while (!step.done) {
    const event = step.value;
    let value: number | undefined;
    if (event.kind === "read") value = bytes[event.position];
    else if (event.kind === "group-write") groups.set(event.index, event.value);
    else if (event.kind === "group-read") value = groups.get(event.index);
    else if (event.kind === "color-write") colors.set(event.index, event.value);
    else if (event.kind === "color-read") value = colors.get(event.index);
    else if (event.kind === "header" || event.kind === "footer") story = event.active ? event.kind : "body";
    else if (event.kind === "text") for (const char of event.value) if (char.trim()) actual[story]!.push([char, event.strike]);
    step = parser.next(value);
  }
  return actual;
}

for (const sample of reference.cases) it(`retains recorded header strike scopes: ${sample.name}`, async () => {
  const input = new Uint8Array(Buffer.from(sample.inputBase64, "base64"));
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  const expected = Object.fromEntries(["header", "footer"].map(story => [story,
    [`${story === "header" ? "HDR" : "FTR"}[First`, "Middle", "Last]"].flatMap((text, index) =>
      [...text].map(char => [char, sample.strike[index]!] as const))]));
  const rtf = await convert(input, "rtf");
  assert.deepEqual(strikes(rtf), {...expected, body: [..."BODY1BODY2BODY3"].map(char => [char, false])});

  // Check painted strikes as well as editable RTF state. Direct ODT rendering
  // separates import/rendering regressions from lost RTF run properties.
  for (const source of ["odt", "rtf"]) {
    const pdf = PdfDocument.load(await convert(source === "odt" ? input : rtf, "pdf", source));
    assert.equal(pdf.pageCount, 3);
    for (let index = 0; index < pdf.pageCount; index++) {
      const page = pdf.getPage(index), display = page.evaluateDisplayList();
      assert.deepEqual([page.width, page.height], [612, 792]);
      const glyphs = display.glyphs.filter(glyph => glyph.unicode.trim());
      const actual = glyphs.map(glyph => {
        const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
        const count = display.paths.filter(path => {
          const [start, end] = path.segments;
          return path.strokeColor && path.segments.length === 2 && start?.kind === "move" && end?.kind === "line"
            && start.x < middle && end.x > middle && Math.abs(start.y - end.y) < 0.01
            && start.y > glyph.baselineY && start.y < glyph.baselineY + glyph.fontSize / 2;
        }).length;
        return [glyph.unicode, count] as const;
      });
      const text = glyphs.map(glyph => glyph.unicode).join("");
      const stories = [...Object.values(expected), [...`BODY${index + 1}`].map(char => [char, false] as const)];
      stories.sort((a, b) => text.indexOf(a.map(([char]) => char).join("")) - text.indexOf(b.map(([char]) => char).join("")));
      assert.deepEqual(actual, stories.flat().map(([char, strike]) => [char, Number(strike)]), `${source} page ${index + 1}`);
    }
  }
});
