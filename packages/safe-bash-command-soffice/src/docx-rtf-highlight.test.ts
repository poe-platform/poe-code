import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { tokenizeRtf } from "safe-bash-command-unrtf";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";
import { docxMetadata, docxDocumentPrefix, docxDocumentSuffix } from "./docx-parts.js";

const encode = (text: string) => new TextEncoder().encode(text);
const input = createStoredZipArchive(Object.fromEntries(Object.entries({
  ...docxMetadata,
  "word/document.xml": docxDocumentPrefix + '<w:p><w:r><w:rPr><w:highlight w:val="yellow"/><w:color w:val="FF0000"/></w:rPr><w:t>First</w:t><w:br/><w:t>Second</w:t></w:r><w:r><w:t>Plain</w:t></w:r><w:r><w:rPr><w:highlight w:val="yellow"/><w:color w:val="FF0000"/></w:rPr><w:t>Yellow</w:t></w:r><w:r><w:rPr><w:highlight w:val="none"/><w:b/></w:rPr><w:t>None</w:t></w:r></w:p><w:p><w:r><w:t>After</w:t></w:r></w:p>' + docxDocumentSuffix
}).map(([name, text]) => [name, encode(text)])));

for (const route of ["command", "file"] as const) it(`retains editable yellow highlighting and resets adjacent runs (${route})`, async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.docx", input);
  const args = ["--convert-to", "rtf", "/input.docx"];
  let diagnostic = "";
  const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
  const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
  assert.equal(result.exitCode, 0, diagnostic);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  const bytes = await readFuseFile(fs, "/input.rtf");
  const palette: number[] = [], stack: typeof state[] = [], characters: [string, number | undefined, number][] = [];
  let state = {hidden: false, palette: false, highlight: 0, color: 0}, rgb = 0;
  for await (const token of tokenizeRtf(toByteSource(bytes), {signal: new AbortController().signal})) {
    if (token.kind === "open") { stack.push({...state}); }
    else if (token.kind === "close") state = stack.pop()!;
    else if (token.kind === "control") {
      if ((token.name === "fonttbl" || token.name === "stylesheet")) state.hidden = true;
      else if (token.name === "colortbl") { state.hidden = true; state.palette = true; }
      else if (state.palette && token.name === "red") rgb += token.parameter! << 16;
      else if (state.palette && token.name === "green") rgb += token.parameter! << 8;
      else if (state.palette && token.name === "blue") rgb += token.parameter!;
      else if (token.name === "highlight") state.highlight = token.parameter!;
      else if (token.name === "cf") state.color = token.parameter!;
      else if (token.name === "plain") { state.highlight = 0; state.color = 0; }
      else if (token.name === "line") characters.push(["\n", state.highlight ? palette[state.highlight] : undefined, palette[state.color] ?? 0]);
    } else if (token.kind === "byte") {
      if (state.palette && token.byte === 59) { palette.push(rgb); rgb = 0; }
      else if (!state.hidden && token.byte >= 32) characters.push([String.fromCharCode(token.byte), state.highlight ? palette[state.highlight] : undefined, palette[state.color] ?? 0]);
    }
  }
  assert.deepEqual(characters, [
    ["First\nSecond", 0xffff00, 0xff0000], ["Plain", undefined, 0],
    ["Yellow", 0xffff00, 0xff0000], ["NoneAfter", undefined, 0]
  ].flatMap(([text, highlight, color]) => [...text as string].map(char => [char, highlight, color])));
  assert.equal(palette.filter(color => color === 0xffff00).length, 1);
});

for (const failure of ["output limit", "cancellation"] as const) it(`keeps source and existing output on highlight ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), previous = encode("existing output");
  await writeFuseFile(fs, "/input.docx", input);
  await writeFuseFile(fs, "/input.rtf", previous);
  const operation = runSofficeFileCli(["--convert-to", "rtf", "/input.docx"], {
    filesystem: fs, signal: controller.signal, limits: failure === "output limit" ? {maxOutputBytes: 10} : {},
    inputBudget: {check() { if (failure === "cancellation") setTimeout(() => controller.abort(), 0); }},
    stdout: {async write() {}}, stderr: {async write() {}}
  });
  if (failure === "cancellation") await assert.rejects(operation, {name: "AbortError"});
  else assert.equal((await operation).exitCode, 1);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.rtf"), previous);
});
