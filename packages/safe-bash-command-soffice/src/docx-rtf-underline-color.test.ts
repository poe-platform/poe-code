import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { tokenizeRtf } from "safe-bash-command-unrtf";
import { docxMetadata } from "./docx-parts.js";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const encode = (value: string) => new TextEncoder().encode(value);
const cases = [
  {text: "Red", color: "FF0000", underline: "single", rgb: 0xff0000},
  {text: "Auto", color: "auto", underline: "single", rgb: undefined},
  {text: "Teal", color: "12aBcD", underline: "double", rgb: 0x12abcd},
  {text: "Default", color: undefined, underline: "single", rgb: undefined},
  {text: "Black", color: "000000", underline: "single", rgb: 0},
  {text: "RedAgain", color: "FF0000", underline: "single", rgb: 0xff0000},
  {text: "Off", color: "FF0000", underline: "none", rgb: undefined}
];
const paragraph = `<w:p>${cases.map(c => `<w:r><w:rPr><w:color w:val="000000"/><w:u w:val="${c.underline}"${c.color === undefined ? "" : ` w:color="${c.color}"`}/></w:rPr><w:t>${c.text}</w:t></w:r>`).join("")}<w:r><w:t>Plain</w:t></w:r></w:p>`;

for (const route of ["command", "file"] as const) for (const table of [false, true]) it(`retains independent DOCX underline colors and automatic resets (${route}, table=${table})`, async () => {
  const input = createStoredZipArchive({
    ...Object.fromEntries(Object.entries(docxMetadata).map(([name, text]) => [name, encode(text)])),
    "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${table ? `<w:tbl><w:tblGrid><w:gridCol w:w="9000"/></w:tblGrid><w:tr><w:tc>${paragraph}</w:tc></w:tr></w:tbl>` : paragraph}</w:body></w:document>`)
  });
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.docx", input);
  const args = ["--headless", "--convert-to", "rtf", "--outdir", "/output", "/input.docx"];
  let diagnostic = "";
  const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
  const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
  assert.equal(result.exitCode, 0, diagnostic);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  const bytes = await readFuseFile(fs, "/output/input.rtf");
  const palette: number[] = [], stack: typeof state[] = [], characters: [string, number, number | undefined, number][] = [];
  let state = {hidden: false, palette: false, underline: 0, underlineColor: 0, color: 0}, rgb = 0;
  for await (const token of tokenizeRtf(toByteSource(bytes), {signal: new AbortController().signal})) {
    if (token.kind === "open") stack.push({...state});
    else if (token.kind === "close") state = stack.pop()!;
    else if (token.kind === "control") {
      if ((token.name === "fonttbl" || token.name === "stylesheet")) state.hidden = true;
      else if (token.name === "colortbl") { state.hidden = true; state.palette = true; }
      else if (state.palette && token.name === "red") rgb += token.parameter! << 16;
      else if (state.palette && token.name === "green") rgb += token.parameter! << 8;
      else if (state.palette && token.name === "blue") rgb += token.parameter!;
      else if (token.name === "ulc") { state.underlineColor = token.parameter!; assert.ok(state.underlineColor < palette.length); }
      else if (token.name === "ul" || token.name === "uldb") state.underline = token.parameter === 0 ? 0 : token.name === "uldb" ? 2 : 1;
      else if (token.name === "ulnone") state.underline = 0;
      else if (token.name === "cf") state.color = token.parameter!;
      else if (token.name === "plain") { state.underline = 0; state.underlineColor = 0; state.color = 0; }
    } else if (token.kind === "byte") {
      if (state.palette && token.byte === 59) { palette.push(rgb); rgb = 0; }
      else if (!state.hidden && token.byte >= 32) characters.push([String.fromCharCode(token.byte), state.underline, state.underlineColor ? palette[state.underlineColor] : undefined, palette[state.color] ?? 0]);
    }
  }
  // Resolve selectors through the actual palette; a text-color workaround fails this check.
  assert.deepEqual(characters, [
    ...cases.flatMap(c => [...c.text].map(char => [char, c.underline === "none" ? 0 : c.underline === "double" ? 2 : 1, c.rgb, 0])),
    ...[..."Plain"].map(char => [char, 0, undefined, 0])
  ]);
  assert.deepEqual(palette.slice(1).sort((a, b) => a - b), [0, 0x12abcd, 0xff0000]);
  assert.equal(stack.length, 0);
});
