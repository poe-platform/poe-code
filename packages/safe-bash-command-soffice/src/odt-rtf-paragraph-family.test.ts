import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";
import { docxFontFamilies } from "./docx-run-font.js";
import { rtfTextSteps } from "./rtf-text.js";

const encode = (text: string) => new TextEncoder().encode(text);
async function convert(input: Uint8Array, route = "command") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const args = ["--headless", "--convert-to", "rtf", "/input.odt"];
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.rtf"]);
    return await readFuseFile(fs, "/input.rtf");
  } finally {await fs.destroy();}
}

function runs(bytes: Uint8Array) {
  const groups = new Map<number, number>(), fonts = new Map<number, number>(), colors = new Map<number, number>();
  const result: {text: string; family: string | undefined; size: number; paragraphEnd: boolean}[] = [];
  const parser = rtfTextSteps(bytes.length);
  let step = parser.next();
  while (!step.done) {
    const event = step.value;
    let value: number | undefined;
    if (event.kind === "read") value = bytes[event.position];
    else if (event.kind === "group-write") groups.set(event.index, event.value);
    else if (event.kind === "group-read") value = groups.get(event.index);
    else if (event.kind === "font-write") fonts.set(event.index, event.value);
    else if (event.kind === "color-write") colors.set(event.index, event.value);
    else if (event.kind === "color-read") value = colors.get(event.index);
    else if (event.kind === "text") result.push({text: event.value, family: docxFontFamilies[fonts.get(event.font) ?? 0], size: event.size, paragraphEnd: event.paragraphEnd});
    step = parser.next(value);
  }
  return result;
}

// Original inputs from recorded Matbee 2.7.2 / LibreOffice WASM 24.8.8.
// RTF rereads preserve all three inherited Base paragraph-mark families.
// Courier 12pt isolates family: trailing 8/36pt breaks give baselines
// 64/91.2/104.8pt; forcing Times gives 64/91.4/105pt at the correct 12pt size.
// Family-only preamble correction matches reference pixels at 144/288/576 DPI.
// Arial masks that height difference but must retain its saved family too.
for (const [family, expected] of [["Arial", "Arial"], ["Times-New-Roman", "Times New Roman"], ["Courier-New", "Courier"]])
for (const breakSize of [8, 36]) it(`preserves recorded ${family} 12pt paragraph marks with trailing ${breakSize}pt breaks`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-rtf-paragraph-family/odt-terminal-line-font-${family}-12-break${breakSize}.odt`, import.meta.url)));
  const actual = runs(await convert(input));
  assert.deepEqual(actual.filter(run => run.paragraphEnd).map(({family, size}) => ({family, size})),
    Array.from({length: 3}, () => ({family: expected, size: 12})));
  const body = actual.filter(run => !run.paragraphEnd);
  assert.equal(body.map(run => run.text).join(""), "A\nResetA\n");
  assert.ok(body.every(run => run.family === expected));
  assert.deepEqual(body.filter(run => run.text === "\n").map(run => run.size), [breakSize, breakSize]);
  assert.ok(body.filter(run => run.text !== "\n").every(run => run.size === 12));
});

// Recorded Matbee 2.7.2 / LibreOffice WASM 24.8.8 RTF output, including
// direct/reset automatic styles. Marks were also checked against its RTF-to-DOCX
// rereads. Automatic styles affect visible runs; marks keep named/default origins.
// Compare trailing cases to the exported RTF, whose layout normalizes the ODT.
const origins: {name: string; runs: ReturnType<typeof runs>}[] = JSON.parse(
  await readFile(new URL("./fixtures/odt-rtf-paragraph-origin/recorded.json", import.meta.url), "utf8"));
for (const sample of origins) it(`preserves recorded paragraph font origins: ${sample.name}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-rtf-paragraph-origin/${sample.name}.odt`, import.meta.url)));
  assert.deepEqual(runs(await convert(input)), sample.runs);
});

for (const defaults of [undefined, "Arial", "Courier New"]) it(`keeps paragraph families independent of spans, breaks and adjacent paragraphs (default=${defaults ?? "absent"})`, async () => {
  const input = createStoredZipArchive({
    "styles.xml": encode(`<office:document-styles><office:styles>
      ${defaults ? `<style:default-style style:family="paragraph"><style:text-properties fo:font-family="${defaults}"/></style:default-style>` : ""}
      <style:style style:name="Base" style:family="paragraph"><style:text-properties fo:font-family="Courier New" fo:font-size="12pt"/></style:style>
      <style:style style:name="Parent" style:family="paragraph" style:parent-style-name="Base"/>
    </office:styles></office:document-styles>`),
    "content.xml": encode(`<office:document-content><office:automatic-styles>
      <style:style style:name="Child" style:family="paragraph" style:parent-style-name="Parent"/>
      <style:style style:name="Direct" style:family="paragraph" style:parent-style-name="Child"><style:text-properties fo:font-family="Arial"/></style:style>
      <style:style style:name="Reset" style:family="paragraph" style:parent-style-name="Direct"><style:text-properties fo:font-family="Times New Roman"/></style:style>
      <style:style style:name="Visible" style:family="text"><style:text-properties fo:font-family="Times New Roman"/></style:style>
      <style:style style:name="Break" style:family="text"><style:text-properties fo:font-family="Arial" fo:font-size="36pt"/></style:style>
    </office:automatic-styles><office:body><office:text>
      <text:p text:style-name="Child"><text:span text:style-name="Visible">A</text:span></text:p>
      <text:p text:style-name="Child"/>
      <text:p text:style-name="Child">B<text:span text:style-name="Break"><text:line-break/></text:span></text:p>
      <text:p text:style-name="Direct"/>
      <text:p text:style-name="Reset"/>
      <text:p text:style-name="Child"/>
      <text:p/>
    </office:text></office:body></office:document-content>`)
  });
  const output = await convert(input, "file"), actual = runs(output);
  assert.deepEqual(actual.filter(run => run.paragraphEnd).map(run => run.family),
    ["Courier", "Courier", "Courier", "Courier", "Courier", "Courier", defaults === "Courier New" ? "Courier" : defaults ?? "Times New Roman"]);
  assert.deepEqual(actual.filter(run => !run.paragraphEnd), [
    {text: "A", family: "Times New Roman", size: 12, paragraphEnd: false},
    {text: "B", family: "Courier", size: 12, paragraphEnd: false},
    {text: "\n", family: "Arial", size: 36, paragraphEnd: false}
  ]);
  assert.ok(new TextDecoder().decode(output).includes("{\\fonttbl{\\f0 Arial;}{\\f1 Times New Roman;}{\\f2 Courier New;}{\\f3 Cambria;}{\\f4 Calibri;}}"));
});
