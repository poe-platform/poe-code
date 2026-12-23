import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeFileCli} from "./index.js";
import {rtfTextSteps} from "./rtf-text.js";
import reference from "./fixtures/odt-rtf-header-page.json" with {type: "json"};

async function convert(input: Uint8Array, source = "odt", format = "rtf") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, `/input.${source}`, input);
    const args = ["--headless", "--convert-to", format, `/input.${source}`];
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
    const result = source === "odt" ? await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io})
      : await runSofficeFileCli(args, {filesystem: fs, ...io});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, `/input.${source}`), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), [`input.${source}`, `input.${format}`].sort());
    return await readFuseFile(fs, `/input.${format}`);
  } finally {await fs.destroy();}
}

function fields(bytes: Uint8Array) {
  const parser = rtfTextSteps(bytes.length, true), groups = new Map<number, number>(), colors = new Map<number, number>();
  const fields: string[][] = [];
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
    else if (event.kind === "text" && event.pageField) fields.push([story, event.pageField]);
    step = parser.next(value);
  }
  return fields;
}

// Recorded LibreOffice WASM 24.8.8 / converter 2.7.2 exports and RTF-to-PDF
// rereads. Compare live instructions separately from their evaluated page values;
// a cached first-page number must not pass as an editable PAGE field.
for (const sample of reference.cases) it(`preserves live header PAGE content: ${sample.name}`, async () => {
  const input = new Uint8Array(Buffer.from(sample.inputBase64, "base64"));
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  const rtf = await convert(input);
  assert.deepEqual(fields(rtf), sample.fields);
  const pdf = PdfDocument.load(await convert(rtf, "rtf", "pdf"));
  assert.equal(pdf.pageCount, sample.pages.length);
  for (const [index, expected] of sample.pages.entries()) {
    const page = pdf.getPage(index);
    assert.deepEqual([page.width, page.height], [612, 792]);
    assert.deepEqual(page.extractText().split("\n").filter(Boolean).sort(), expected);
  }
});
