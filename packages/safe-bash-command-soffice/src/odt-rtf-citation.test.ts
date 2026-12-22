import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { tokenizeRtf } from "safe-bash-command-unrtf";
import { createSofficeCommand } from "./index.js";
import { rtfTextSteps } from "./rtf-text.js";
import { docxFontFamilies } from "./docx-run-font.js";

// Recorded LibreOffice WASM 2.7.2, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0,
// embedded core d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1. ODT uses identifier
// displays here; the DOCX route's cached title is intentionally different.
function characters(bytes: Uint8Array) {
  const groups = new Map<number, number>(), fonts = new Map<number, number>(), colors = new Map<number, number>();
  const result = [];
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
    else if (event.kind === "text") result.push({text: event.value, font: docxFontFamilies[fonts.get(event.font) ?? 0], size: event.size, color: event.color, bold: event.bold, italic: event.italic, alignment: event.alignment, left: event.leftIndent, right: event.rightIndent, first: event.firstLineIndent});
    step = parser.next(value);
  }
  return result;
}

// Writer's bibliography importer inserts the field using paragraph-style
// inheritance. Direct fldrslt formatting alone passes a text reader but is lost
// on the recorded WASM reread, so compare that insertion context separately.
async function fieldContexts(bytes: Uint8Array) {
  const styles = new Map<number, Map<string, number>>();
  let state = {sheet: false, style: 0, definition: undefined as Map<string, number> | undefined};
  const stack: typeof state[] = [], contexts: Map<string, number>[] = [];
  for await (const token of tokenizeRtf(toByteSource(bytes), {signal: new AbortController().signal})) {
    if (token.kind === "open") { stack.push(state); state = {...state}; }
    else if (token.kind === "close") state = stack.pop()!;
    else if (token.kind === "control") {
      if (token.name === "stylesheet") state.sheet = true;
      if (token.name === "s" && token.parameter !== undefined) {
        state.style = token.parameter;
        if (state.sheet) { state.definition = new Map(); styles.set(state.style, state.definition); }
      }
      if (state.sheet && state.definition && ["f", "fs", "cf", "b", "i"].includes(token.name))
        state.definition.set(token.name, token.parameter ?? 1);
      if (token.name === "field") {
        const context = styles.get(state.style);
        assert.ok(context, "citation field has a declared paragraph style for Writer rereads");
        contexts.push(context);
      }
    }
  }
  const rtf = new TextDecoder().decode(bytes), header = rtf.slice(0, rtf.indexOf("\\sectd"));
  return contexts.map(context => {
    const controls = [...context].map(([name, value]) => `\\${name}${value}`).join("");
    const run = characters(new TextEncoder().encode(`${header}\\plain${controls} X}`)).find(run => run.text === "X")!;
    return {font: run.font, size: run.size, color: run.color, bold: run.bold, italic: run.italic};
  });
}

for (const name of ["plain", "book", "stale-cache", "two-citations", "paragraph-style"]) it(`preserves recorded ODT RTF citation identity, display and formatting: ${name}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-rtf-citations/${name}.odt`, import.meta.url)));
  const reference = new Uint8Array(await readFile(new URL(`./fixtures/odt-rtf-citations/${name}.rtf`, import.meta.url)));
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "rtf", "--outdir", "/output", "/input.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) { diagnostic += new TextDecoder().decode(bytes); }}
    });
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    const output = await readFuseFile(fs, "/output/input.rtf"), rtf = new TextDecoder().decode(output);
    const fields = (value: string) => [...value.matchAll(/\\fldinst\s+CITATION\s+"([^"]*)"/g)].map(match => match[1]);
    assert.deepEqual(fields(rtf), fields(new TextDecoder().decode(reference)));
    assert.deepEqual(await fieldContexts(output), await fieldContexts(reference));
    const actual = characters(output), expected = characters(reference);
    assert.equal(actual.map(run => run.text).join(""), expected.map(run => run.text).join(""));
    assert.deepEqual(actual.filter(run => run.text !== "\n"), expected.filter(run => run.text !== "\n"));
    assert.ok(!rtf.includes("OldCache"));
    assert.ok(!rtf.includes("Analytical Notes"));
  } finally { await fs.destroy(); }
});
