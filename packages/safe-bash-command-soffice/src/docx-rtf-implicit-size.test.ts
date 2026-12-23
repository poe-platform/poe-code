import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {tokenizeRtf} from "safe-bash-command-unrtf";
import {createSofficeCommand, runSofficeFileCli} from "./index.js";

const recorded = JSON.parse(readFileSync(new URL("./fixtures/docx-rtf-implicit-size/wasm.json", import.meta.url), "utf8")) as {
  cases: {name: string; sha256: string; paragraphSize: number; spans: {text: string; size: number; color: number}[]}[];
};

for (const row of recorded.cases) it(`preserves recorded WASM default and run sizes: ${row.name}`, async () => {
  const source = new Uint8Array(readFileSync(new URL(`./fixtures/docx-rtf-implicit-size/${row.name}.docx`, import.meta.url)));
  assert.equal(createHash("sha256").update(source).digest("hex"), row.sha256);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", source);
    const args = ["--headless", "--convert-to", "rtf", "/input.docx"];
    let diagnostic = "";
    const io = {signal: new AbortController().signal, stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}}};
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), source);
    const output = await readFuseFile(fs, "/input.rtf"), rtf = new TextDecoder().decode(output);
    let state = {size: 24, font: 0, color: 0, style: 0}, body = false, text = "";
    const stack: typeof state[] = [], characters: typeof state[] = [];
    const styles = new Map<number, number>(), marks: number[] = [];
    for await (const token of tokenizeRtf(toByteSource(output), {signal: io.signal})) {
      if (token.kind === "open") stack.push({...state});
      if (token.kind === "close") {
        if (!body && state.style) styles.set(state.style, state.size / 2);
        state = stack.pop()!;
      }
      if (token.kind === "byte" && token.byte > 32 && body) {text += String.fromCharCode(token.byte); characters.push({...state});}
      if (token.kind !== "control") continue;
      if (token.name === "pard") body = true;
      if (token.name === "plain") {state.size = 24; state.font = 0; state.color = 0;}
      if (token.name === "s") {
        state.style = token.parameter!;
        if (body) state.size = (styles.get(state.style) ?? 12) * 2;
      }
      if (token.name === "fs") state.size = token.parameter!;
      if (token.name === "f") state.font = token.parameter!;
      if (token.name === "cf") state.color = token.parameter!;
      if (token.name === "par" || token.name === "cell") marks.push(state.size / 2);
      assert.notEqual(token.name, "trrh", "font metrics must not be replaced with a fixed row height");
    }
    assert.equal(text.length, row.spans.reduce((sum, span) => sum + span.text.length, 0));
    for (const span of row.spans) {
      const offset = text.indexOf(span.text);
      assert.ok(offset >= 0, span.text);
      for (const character of characters.slice(offset, offset + span.text.length)) {
        assert.equal(character.size / 2, span.size, span.text);
        assert.ok(rtf.includes(`{\\f${character.font}\\fnil Arial;}`), span.text);
        assert.equal(character.color, 1, span.text);
      }
      assert.equal(span.color, 0x3466a3);
    }
    assert.ok(rtf.includes("\\red52\\green102\\blue163;"));
    assert.ok(styles.size > 0);
    assert.deepEqual([...new Set(styles.values())], [row.paragraphSize], "paragraph-end metrics use the resolved document default");
    assert.deepEqual([...new Set(marks)], [row.paragraphSize]);
    // One public file-API control; the command owns the behavior matrix.
    if (row.name === "table-implicit-size-empty-styles-implicit") {
      assert.equal((await runSofficeFileCli(args, {filesystem: fs, ...io})).exitCode, 0, diagnostic);
      assert.deepEqual(await readFuseFile(fs, "/input.rtf"), output);
    }
  } finally {await fs.destroy();}
});
