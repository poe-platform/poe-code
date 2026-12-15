import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createLibreofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";

const modes = ["sync", "soffice"] as const;
const text = "One two three four five six seven eight nine ten. ".repeat(5).trim();
const encode = (text: string) => new TextEncoder().encode(text);
const fixture = (properties: string, styles = "", content = text) => createStoredZipArchive({
  "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr>${properties}</w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="22"/></w:rPr><w:t>${content}</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="8640" w:h="15840"/><w:pgMar w:left="1440" w:right="1440" w:top="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`),
  "word/styles.xml": encode(`<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${styles}</w:styles>`)
});
async function convert(input: Uint8Array, mode: typeof modes[number] | "async" | "libreoffice", failure = false) {
  const fs = createMemoryFuseFileSystem(), previous = encode("Existing PDF"), original = input.slice();
  const files = new Map([["/input.docx", input], ["/input.pdf", previous]]);
  try {
    for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/", "/input.docx"];
    let stderr = "";
    const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files)
      : await (mode === "soffice" ? createSofficeCommand() : createLibreofficeCommand()).execute({command: mode, cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
        stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
      });
    stderr = "stderr" in result ? result.stderr : stderr;
    assert.equal(result.exitCode, failure ? 1 : 0, stderr);
    const command = mode === "soffice" || mode === "libreoffice";
    assert.deepEqual(command ? await readFuseFile(fs, "/input.docx") : files.get("/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
    const output = command ? await readFuseFile(fs, "/input.pdf") : files.get("/input.pdf")!;
    if (failure) {
      assert.ok(stderr.includes("paragraph indent"), stderr);
      assert.deepEqual(output, previous);
      return [];
    }
    assert.equal(stderr, "");
    const pdf = PdfDocument.load(output);
    assert.equal(pdf.pageCount, 1);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    return [...new Set(glyphs.map(g => g.baselineY))].map(y => glyphs.filter(g => g.baselineY === y));
  } finally { await fs.destroy(); }
}

// Line breaks from the supplied LibreOffice WASM PDFs; trailing spaces are omitted.
const reference = [
  ["One two three four five six seven eight nine ten. One two", "three four five six seven eight nine ten. One two three four", "five six seven eight nine ten. One two three four five six", "seven eight nine ten. One two three four five six seven", "eight nine ten."],
  ["One two three four five six seven eight nine", "ten. One two three four five six seven eight", "nine ten. One two three four five six seven", "eight nine ten. One two three four five six", "seven eight nine ten. One two three four five", "six seven eight nine ten."]
];
for (const mode of modes) for (const [index, name] of ["zero", "inch"].entries())
test(`DOCX supplied right-${name} fixture matches reference wrapping (${mode})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-right-indent/paragraph-right-${name}.docx`, import.meta.url)));
  const lines = await convert(input, mode);
  assert.deepEqual(lines.map(line => line.map(g => g.unicode).join("").trimEnd()), reference[index]);
  for (const line of lines) {
    assert.equal(line[0]!.matrix[4], 72.1);
    assert.ok(Math.max(...line.map(g => g.matrix[4] + g.advanceWidth)) <= 360.1 - index * 72 + 0.002);
  }
});

const style = (id: string, properties: string, base = "", isDefault = false) => `<w:style w:type="paragraph" w:styleId="${id}"${isDefault ? ' w:default="1"' : ""}>${base ? `<w:basedOn w:val="${base}"/>` : ""}<w:pPr>${properties}</w:pPr></w:style>`;
for (const mode of ["async", "libreoffice"] as const) {
  test(`DOCX right indentation matches command output through the ${mode} wrapper`, async () => {
    const input = fixture('<w:pStyle w:val="Indented"/><w:ind w:left="720" w:firstLine="360"/><w:jc w:val="right"/>',
      style("Indented", '<w:ind w:right="1440"/>'));
    assert.deepEqual(await convert(input, mode), await convert(input, "soffice"));
  });
  test(`DOCX invalid right indentation preserves output through the ${mode} wrapper`, async () => {
    await convert(fixture('<w:ind w:right="oops"/>'), mode, true);
  });
}

for (const mode of modes) for (const [name, properties, styles, expected] of [
  ["direct right", '<w:ind w:right="1440"/>', "", 1],
  ["direct end", '<w:ind w:end="1440"/>', "", 1],
  ["end overrides right", '<w:ind w:right="0" w:end="1440"/>', "", 1],
  ["default style", "", style("Normal", '<w:ind w:right="1440"/>', "", true), 1],
  ["document defaults", "", '<w:docDefaults><w:pPrDefault><w:pPr><w:ind w:end="1440"/></w:pPr></w:pPrDefault></w:docDefaults>', 1],
  ["style chain", '<w:pStyle w:val="Child"/>', style("Base", '<w:ind w:right="1440"/>') + style("Child", "", "Base"), 1],
  ["partial override", '<w:pStyle w:val="Base"/><w:ind w:firstLine="0"/>', style("Base", '<w:ind w:end="1440"/>'), 1],
  ["direct zero", '<w:pStyle w:val="Base"/><w:ind w:right="0"/>', style("Base", '<w:ind w:end="1440"/>'), 0],
  ["child zero", '<w:pStyle w:val="Child"/>', style("Base", '<w:ind w:right="1440"/>') + style("Child", '<w:ind w:end="0"/>', "Base"), 0]
] as const) test(`DOCX resolves ${name} end indentation (${mode})`, async () => {
  const lines = await convert(fixture(properties, styles), mode);
  assert.deepEqual(lines.map(line => line.map(g => g.unicode).join("").trimEnd()), reference[expected]);
  assert.ok(lines.every(line => line[0]!.matrix[4] === 72.1));
});

for (const mode of modes) for (const [attributes, first, rest, right] of [
  ['w:left="720" w:right="1440"', 108, 108, 288],
  ['w:left="720" w:right="1440" w:firstLine="360"', 126, 108, 288],
  ['w:left="720" w:right="1440" w:firstLine="720" w:hanging="360"', 90, 108, 288],
  ['w:left="-720" w:right="1440"', 36, 36, 288],
  ['w:left="720" w:right="-720"', 108, 108, 396]
] as const) test(`DOCX combines signed right indentation with ${attributes} (${mode})`, async () => {
  const lines = await convert(fixture(`<w:ind ${attributes}/>`), mode);
  assert.ok(lines.length > 1);
  for (const [index, line] of lines.entries()) {
    assert.equal(line[0]!.matrix[4], (index ? rest : first) + 0.1);
    assert.ok(Math.max(...line.map(g => g.matrix[4] + g.advanceWidth)) <= right + 0.1 + 0.002);
  }
  if (right > 360) assert.ok(lines.some(line => line.some(g => g.matrix[4] > 360)));
  assert.equal(lines.flat().map(g => g.unicode).join("").split(" ").join(""), text.split(" ").join(""));
});

for (const mode of modes) for (const alignment of ["left", "center", "right"])
test(`DOCX end indentation respects ${alignment} alignment (${mode})`, async () => {
  const properties = `<w:jc w:val="${alignment}"/>`;
  const before = await convert(fixture(properties, "", "Marker"), mode);
  const after = await convert(fixture(properties + '<w:ind w:right="1440"/>', "", "Marker"), mode);
  const delta = alignment === "left" ? 0 : alignment === "center" ? -36 : -72;
  assert.ok(Math.abs(after[0]![0]!.matrix[4] - before[0]![0]!.matrix[4] - delta) < 0.002);
});

for (const mode of modes) for (const attributes of ['w:right="oops"', 'w:end="1.5"', `w:right="${"9".repeat(65)}"`, 'w:right="5760"', 'w:left="1440" w:right="4320"', 'w:firstLine="720" w:right="5040"', 'w:hanging="720" w:right="5760"'])
test(`DOCX invalid or exhausted right indentation preserves source and prior output (${mode}, ${attributes})`, async () => {
  await convert(fixture(`<w:ind ${attributes}/>`), mode, true);
});

for (const alignment of [undefined, "left", "center", "right"])
test(`DOCX RTL end indentation preserves logical ${alignment ?? "default"} alignment`, async () => {
  const properties = `<w:bidi/>${alignment ? `<w:jc w:val="${alignment}"/>` : ""}`;
  const before = await convert(fixture(properties, "", "Marker"), "soffice");
  const after = await convert(fixture(properties + '<w:ind w:right="1440"/>', "", "Marker"), "soffice");
  const delta = alignment === "right" ? 72 : alignment === "center" ? 36 : 0;
  assert.ok(Math.abs(after[0]![0]!.matrix[4] - before[0]![0]!.matrix[4] - delta) < 0.002);
});

for (const failure of ["inherited invalid indent", "output limit", "cancel publication"] as const)
test(`DOCX end indentation preserves atomic output on ${failure}`, async () => {
  const input = fixture("", style("Normal", `<w:ind w:right="${failure === "inherited invalid indent" ? "invalid" : "1440"}"/>`, "", true));
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), previous = encode("Existing PDF");
  const fs = {...backing, async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
    if (failure === "cancel publication") controller.abort();
    return backing.publish!(...args);
  }};
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const command = createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 8}} : {});
    const run = async () => command.execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
    });
    if (failure === "inherited invalid indent") assert.equal((await run()).exitCode, 1);
    else if (failure === "output limit") await assert.rejects(run, error => error instanceof Error && error.message.includes("Output byte limit"));
    else await assert.rejects(run, {name: "AbortError"});
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await backing.destroy(); }
});
