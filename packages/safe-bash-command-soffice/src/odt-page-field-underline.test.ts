import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/odt-page-field-underline.json" with {type: "json"};

async function convert(input: Uint8Array, format: string, source = "odt") {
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
    return await readFuseFile(fs, `/output/input.${format}`);
  } finally {await fs.destroy();}
}

for (const sample of reference.cases) for (const expected of sample.outputs) {
  it(`retains recorded page-field underline: ${sample.name} to ${expected.format}`, async () => {
    const input = new Uint8Array(Buffer.from(sample.inputBase64, "base64"));
    assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
    const output = await convert(input, expected.format);
    if (expected.format === "rtf") {
      const rtf = new TextDecoder().decode(output);
      assert.equal(rtf.split("\\fldinst ").length - 1, Number(Boolean(sample.field)));
      if (sample.field) assert.ok(rtf.includes(`\\fldinst ${sample.field}`), "page field stays editable");
    }
    const pdf = PdfDocument.load(expected.format === "pdf" ? output : await convert(output, "pdf", "rtf"));
    assert.equal(pdf.pageCount, expected.pages.length);
    for (const [index, recorded] of expected.pages.entries()) {
      const page = pdf.getPage(index), display = page.evaluateDisplayList();
      assert.deepEqual([page.width, page.height], recorded.size);
      assert.ok(page.extractText().includes(`BODY ${index + 1}`));
      const glyphs = display.glyphs.filter(glyph => glyph.unicode.trim());
      const text = glyphs.map(glyph => glyph.unicode).join("");
      for (const story of recorded.stories) {
        const start = text.indexOf(story.text);
        assert.ok(start >= 0, `${story.text} in ${text}`);
        const underlined = glyphs.slice(start, start + story.text.length).map(glyph => {
          const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
          return display.paths.filter(path => {
            const points = path.segments.filter(segment => segment.kind === "move" || segment.kind === "line");
            return path.strokeColor && points.length === 2
              && Math.min(points[0]!.x, points[1]!.x) < middle && Math.max(points[0]!.x, points[1]!.x) > middle
              && Math.abs(points[0]!.y - points[1]!.y) < 0.01
              && points[0]!.y < glyph.baselineY && points[0]!.y > glyph.baselineY - 3;
          }).length;
        });
        assert.deepEqual(underlined, story.underlined, `${story.text} on page ${index + 1}: digit, prefix, reset and restored text`);
      }
    }
  });
}
