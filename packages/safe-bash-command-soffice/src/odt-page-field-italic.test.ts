import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {tokenizeRtf} from "safe-bash-command-unrtf";
import {createSofficeCommand, createStoredZipArchive, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/odt-page-field-italic.json" with {type: "json"};

async function convert(input: Uint8Array, format: string, source = "odt", failure?: "cancel" | "output-limit") {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const previous = new TextEncoder().encode("previous output"), original = input.slice();
  try {
    await writeFuseFile(fs, `/input.${source}`, input);
    if (failure) await writeFuseFile(fs, `/input.${format}`, previous);
    const args = ["--headless", "--convert-to", format, `/input.${source}`];
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
    const filesystem = {...fs,
      async read(...args: Parameters<typeof fs.read>) {assert.ok(args[3] <= 16384); return fs.read(...args);},
      async write(...args: Parameters<NonNullable<typeof fs.write>>) {assert.ok(args[3].length <= 16384); return fs.write!(...args);},
      async publish(...args: Parameters<NonNullable<typeof fs.publish>>) {
        if (failure === "cancel") controller.abort();
        return fs.publish!(...args);
      }
    };
    const execute = async () => source === "odt" ? createSofficeCommand({limits: failure === "output-limit" ? {maxOutputBytes: 10} : {}})
      .execute({command: "soffice", cwd: "/", env: {}, fs: filesystem, ...createCommandArguments(args),
        signal: controller.signal, stdin: toByteSource(""), ...io})
      : runSofficeFileCli(args, {filesystem, ...io});
    if (failure) await assert.rejects(execute);
    else assert.equal((await execute()).exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, `/input.${source}`), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), [`input.${source}`, `input.${format}`].sort());
    const output = await readFuseFile(fs, `/input.${format}`);
    if (failure) assert.deepEqual(output, previous);
    return output;
  } finally {await fs.destroy();}
}

async function footerRuns(output: Uint8Array) {
  let state = {footer: false, italic: false, instruction: false};
  const stack: typeof state[] = [], runs: [string, boolean][] = [], fields: string[] = [];
  for await (const token of tokenizeRtf(toByteSource(output), {signal: new AbortController().signal})) {
    if (token.kind === "open") {stack.push(state); state = {...state};}
    if (token.kind === "close") state = stack.pop()!;
    if (token.kind === "control") {
      if (token.name === "footer") state.footer = true;
      if (token.name === "plain") state.italic = false;
      if (token.name === "i") state.italic = token.parameter !== 0;
      if (state.footer && token.name === "fldinst") {state.instruction = true; fields.push("");}
    }
    if (token.kind !== "byte" || !state.footer) continue;
    const char = String.fromCharCode(token.byte);
    if (state.instruction) fields[fields.length - 1] += char;
    else if (char.trim()) runs.push([char, state.italic]);
  }
  return {runs, fields: fields.map(field => field.trim())};
}

for (const sample of reference.cases) for (const expected of sample.outputs)
it(`preserves recorded field italic posture: ${sample.name} to ${expected.format}`, async () => {
  const input = new Uint8Array(Buffer.from(sample.inputBase64, "base64"));
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  const output = await convert(input, expected.format);
  if (expected.format === "rtf") {
    const {fields, runs} = await footerRuns(output);
    assert.deepEqual(fields, sample.field ? [sample.field] : []);
    const story = expected.pages[0]!.stories[0]!;
    // RTF keeps a cached result of 1; the live field is evaluated on reread.
    const text = sample.field ? story.text.replace("[3]", "[1]") : story.text;
    assert.deepEqual(runs, [...text].map((char, index) => [char, story.italic[index] === "1"]));
  }
  const pdf = PdfDocument.load(expected.format === "pdf" ? output : await convert(output, "pdf", "rtf"));
  assert.equal(pdf.pageCount, expected.pages.length);
  for (const [index, expectedPage] of expected.pages.entries()) {
    const page = pdf.getPage(index);
    assert.deepEqual([page.width, page.height], expectedPage.size);
    assert.ok(page.extractText().includes(`BODY ${index + 1}`));
    const glyphs = page.evaluateDisplayList().glyphs.filter(glyph => glyph.unicode.trim());
    const text = glyphs.map(glyph => glyph.unicode).join("");
    for (const story of expectedPage.stories) {
      const start = text.indexOf(story.text);
      assert.ok(start >= 0, `${story.text} in ${text}`);
      assert.equal(glyphs.slice(start, start + story.text.length)
        .map(glyph => glyph.fontName.includes("Italic") || glyph.fontName.includes("Oblique") ? "1" : "0").join(""), story.italic);
    }
  }
});

it("sets each RTF field posture independently of preceding text and restores nested resets", async () => {
  const encode = (text: string) => new TextEncoder().encode(text);
  const fields = '<text:page-number>99</text:page-number><text:page-count>99</text:page-count>';
  const input = createStoredZipArchive({
    "content.xml": encode('<office:document-content><office:body><office:text><text:p>Body</text:p></office:text></office:body></office:document-content>'),
    "styles.xml": encode(`<office:document-styles><office:styles>
      <style:style style:name="Italic" style:family="paragraph"><style:text-properties fo:font-style="italic"/></style:style>
      <style:style style:name="Normal" style:family="text"><style:text-properties fo:font-style="normal"/></style:style>
      </office:styles><office:master-styles><style:master-page style:name="Standard"><style:footer>
      <text:p text:style-name="Italic">${fields}Before<text:span text:style-name="Normal">${fields}Reset<text:span>${fields}</text:span></text:span>${fields}After</text:p>
      </style:footer></style:master-page></office:master-styles></office:document-styles>`)
  });
  const {fields: instructions, runs} = await footerRuns(await convert(input, "rtf"));
  assert.deepEqual(instructions, Array.from({length: 4}, () => ["PAGE", "NUMPAGES"]).flat());
  assert.deepEqual(runs, ([["11Before", true], ["11Reset11", false], ["11After", true]] as const)
    .flatMap(([text, italic]) => [...text].map(char => [char, italic])));
});

for (const format of ["pdf", "rtf"]) for (const failure of ["cancel", "output-limit"] as const)
it(`preserves italic fields and existing output on ${format} ${failure}`, async () => {
  const sample = reference.cases.find(sample => sample.name === "odt-footer-count-styles-italic-span-field")!;
  await convert(new Uint8Array(Buffer.from(sample.inputBase64, "base64")), format, "odt", failure);
});
