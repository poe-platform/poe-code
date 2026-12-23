import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { tokenizeRtf } from "safe-bash-command-unrtf";
import { createSofficeCommand } from "./index.js";

// Recorded LibreOffice WASM 24.8.8 (@matbee/libreoffice-converter 2.7.2)
// ODT -> RTF -> PDF: both stories retain these weights on all three pages.
// Span: regular/bold/regular; paragraph: bold/regular/bold; plain: all regular.
for (const sample of ["bold-span", "bold-paragraph", "plain-span"]) {
  it(`preserves recorded ${sample} header weights and matched footer/body controls`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-rtf-header-${sample}.odt`, import.meta.url)));
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.odt", input);
      await mkdirFusePath(fs, "/output");
      await writeFuseFile(fs, "/output/input.rtf", new TextEncoder().encode("previous output"));
      let diagnostic = "";
      const result = await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(["--headless", "--convert-to", "rtf", "--outdir", "/output", "/input.odt"]),
        signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, diagnostic);
      assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
      assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => new TextDecoder().decode(entry.name)), ["input.rtf"]);

      let state = { story: "body", bold: false, font: 0, size: 24, ignored: false };
      const stack: typeof state[] = [];
      const characters: Record<string, [string, boolean, number, number][]> = { header: [], footer: [], body: [] };
      const destinations: string[] = [];
      let pages = 1;
      for await (const token of tokenizeRtf(toByteSource(await readFuseFile(fs, "/output/input.rtf")), {signal: new AbortController().signal})) {
        if (token.kind === "open") { stack.push(state); state = {...state}; }
        else if (token.kind === "close") state = stack.pop()!;
        else if (token.kind === "control") {
          if (token.name === "fonttbl" || token.name === "colortbl") state.ignored = true;
          if (token.name === "header" || token.name === "footer") {
            assert.equal(stack.length, 2, "story is a document-level destination");
            state.story = token.name;
            destinations.push(token.name);
          }
          if (token.name === "plain") { state.bold = false; state.font = 0; state.size = 24; }
          if (token.name === "b") state.bold = token.parameter !== 0;
          if (token.name === "f") state.font = token.parameter!;
          if (token.name === "fs") state.size = token.parameter!;
          if (token.name === "page") pages++;
        } else if (token.kind === "byte" && !state.ignored) {
          characters[state.story]!.push([String.fromCharCode(token.byte), state.bold, state.font, state.size]);
        }
      }
      assert.equal(stack.length, 0);
      assert.equal(pages, 3);
      assert.deepEqual(destinations, ["header", "footer"]);
      for (const [story, prefix] of [["header", "HDR"], ["footer", "FTR"]]) {
        const expected = [
          [`${prefix}[First `, sample === "bold-paragraph"],
          ["Middle", sample === "bold-span"],
          [" Last]", sample === "bold-paragraph"]
        ] as const;
        assert.deepEqual(characters[story!], expected.flatMap(([text, bold]) => Array.from(text, char => [char, bold, 0, 22])), story);
      }
      assert.deepEqual(characters.body, Array.from("BODY 1BODY 2BODY 3", char => [char, false, 0, 22]));
    } finally { await fs.destroy(); }
  });
}
