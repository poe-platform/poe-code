import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {tokenizeRtf} from "safe-bash-command-unrtf";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeFileCli} from "./index.js";

const encode = (value: string) => new TextEncoder().encode(value);
async function inspect(bytes: Uint8Array) {
  const palette: number[] = [], characters: {text: string; story: string; highlight: number | undefined; color: number | undefined}[] = [];
  let state = {hidden: false, palette: false, story: "body", highlight: 0, color: 0}, rgb = 0;
  const stack: typeof state[] = [];
  for await (const token of tokenizeRtf(toByteSource(bytes), {signal: new AbortController().signal})) {
    if (token.kind === "open") stack.push({...state});
    else if (token.kind === "close") state = stack.pop()!;
    else if (token.kind === "control") {
      if (token.name === "fonttbl" || token.name === "stylesheet") state.hidden = true;
      else if (token.name === "colortbl") {state.hidden = true; state.palette = true;}
      else if (state.palette && token.name === "red") rgb += token.parameter! << 16;
      else if (state.palette && token.name === "green") rgb += token.parameter! << 8;
      else if (state.palette && token.name === "blue") rgb += token.parameter!;
      else if (token.name === "header" || token.name === "footer") state.story = token.name;
      else if (token.name === "highlight") state.highlight = token.parameter!;
      else if (token.name === "cf") state.color = token.parameter!;
      else if (token.name === "plain") {state.highlight = 0; state.color = 0;}
    } else if (token.kind === "byte") {
      if (state.palette && token.byte === 59) {palette.push(rgb); rgb = 0;}
      else if (!state.hidden && token.byte >= 32) {
        if (state.highlight) assert.ok(state.highlight < palette.length, "highlight references the color table");
        if (state.color) assert.ok(state.color < palette.length, "text color references the color table");
        characters.push({text: String.fromCharCode(token.byte), story: state.story, highlight: state.highlight ? palette[state.highlight] : undefined, color: palette[state.color]});
      }
    }
  }
  return {palette, characters};
}

// These are the same recorded LibreOffice WASM inputs used by the ODT story tests.
for (const story of ["header", "footer", "body"]) for (const mode of ["on", "off", "inherited", "inherited-reset"]) {
  it(`preserves editable RTF ${story} highlighting: ${mode}`, async () => {
    const source = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-story-highlight/${story}-${mode}.docx`, import.meta.url)));
    const files = new Map([["/input.docx", source]]), saved = source.slice();
    const result = await runSofficeCli(["--headless", "--convert-to", "rtf", "/input.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(source, saved);
    const {palette, characters} = await inspect(files.get("/input.rtf")!);
    assert.deepEqual(characters.filter(run => run.story === story), [..."Mixed Case"].map(text => ({text, story, highlight: mode === "on" ? 0xffff00 : undefined, color: 0x3466a3})));
    assert.equal(palette.filter(color => color === 0xffff00).length, mode === "on" ? 1 : 0);
    if (story !== "body") assert.deepEqual(characters.filter(run => run.story === "body"), [..."Body"].map(text => ({text, story: "body", highlight: undefined, color: 0x3466a3})));
  });
}

it("scopes story highlights, resets and palette entries through command and file APIs", async () => {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const run = (text: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t>${text}</w:t></w:r>`;
  const paragraph = `<w:p><w:pPr><w:rPr><w:color w:val="123456"/></w:rPr></w:pPr>${run("Yellow", '<w:highlight w:val="yellow"/><w:color w:val="FF0000"/>')}${run("Plain", '<w:color w:val="0000FF"/>')}${run("Again", '<w:highlight w:val="yellow"/>')}${run("Reset", '<w:highlight w:val="none"/>')}</w:p>`;
  const source = createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p>${run("Body")}</w:p><w:sectPr><w:headerReference w:type="default" r:id="header"/><w:footerReference w:type="default" r:id="footer"/></w:sectPr></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode(`<Relationships>${["header", "footer"].map(kind => `<Relationship Id="${kind}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}" Target="${kind}.xml"/>`).join("")}</Relationships>`),
    "word/header.xml": encode(`<w:hdr ${ns}>${paragraph}</w:hdr>`),
    "word/footer.xml": encode(`<w:ftr ${ns}>${paragraph}</w:ftr>`)
  });
  const outputs: Uint8Array[] = [];
  for (const api of ["command", "file"]) {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.docx", source);
    const args = ["--headless", "--convert-to", "rtf", "/input.docx"], signal = new AbortController().signal;
    let diagnostic = "";
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}};
    const result = api === "command"
      ? await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal, stdin: toByteSource(""), stdout, stderr})
      : await runSofficeFileCli(args, {filesystem: fs, signal, stdout, stderr});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.equal(diagnostic, "");
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), source);
    outputs.push(await readFuseFile(fs, "/input.rtf"));
  }
  assert.deepEqual(outputs[0], outputs[1]);
  const {palette, characters} = await inspect(outputs[0]!);
  assert.deepEqual(characters, ["header", "footer"].flatMap(story => [
    {text: "Yellow", highlight: 0xffff00, color: 0xff0000},
    {text: "Plain", highlight: undefined, color: 0x0000ff},
    {text: "Again", highlight: 0xffff00, color: 0},
    {text: "Reset", highlight: undefined, color: 0}
  ].flatMap(run => [...run.text].map(text => ({...run, text, story})))).concat([..."Body"].map(text => ({text, story: "body", highlight: undefined, color: 0}))));
  assert.equal(palette.filter(color => color === 0xffff00).length, 1);
  assert.ok(!new TextDecoder().decode(outputs[0]).includes("undefined"));
});
