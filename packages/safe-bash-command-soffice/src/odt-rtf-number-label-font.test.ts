import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { extractRtf, renderRtf, tokenizeRtf } from "safe-bash-command-unrtf";
import { createSofficeCommand, runSofficeFileCli } from "./index.js";

for (const route of ["command", "file"] as const) {
  it(`preserves explicit numbering fonts independently of the body (${route})`, async () => {
    const bodies: string[] = [];
    // LibreOffice WASM 24.8.8 (@matbee/libreoffice-converter 2.7.2) reopens
    // these labels as LiberationSerif / LiberationSans, with an 11pt sans body.
    for (const [fixture, family] of [["times11", "Times New Roman"], ["arial11", "Arial"]] as const) {
      const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-rtf-number-label-${fixture}.odt`, import.meta.url)));
      const fs = createMemoryFuseFileSystem();
      try {
        await writeFuseFile(fs, "/input.odt", input);
        const args = ["--headless", "--convert-to", "rtf", "/input.odt"];
        let diagnostic = "";
        const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }}};
        const signal = new AbortController().signal;
        const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal, stdin: toByteSource(""), ...io});
        assert.equal(result.exitCode, 0, diagnostic);
        assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
        const output = await readFuseFile(fs, "/input.rtf");
        const fonts = new Map<number, string>();
        for await (const event of extractRtf(toByteSource(output), {signal})) {
          if (event.kind === "font") fonts.set(event.font.id, event.font.name);
        }
        let depth = 0, levelDepth = -1, labelFont: number | undefined, labelSize: number | undefined;
        const labels: {font: string | undefined; size: number | undefined}[] = [];
        for await (const token of tokenizeRtf(toByteSource(output), {signal})) {
          if (token.kind === "open") depth++;
          if (token.kind === "close") {
            if (depth === levelDepth) {
              labels.push({font: labelFont === undefined ? undefined : fonts.get(labelFont), size: labelSize});
              levelDepth = -1;
            }
            depth--;
          }
          if (token.kind !== "control") continue;
          if (token.name === "listlevel") { levelDepth = depth; labelFont = undefined; labelSize = undefined; }
          if (depth === levelDepth && token.name === "f") labelFont = token.parameter;
          if (depth === levelDepth && token.name === "fs" && token.parameter !== undefined) labelSize = token.parameter / 2;
        }
        assert.deepEqual(labels, [{font: family, size: 11}], "editable list definition retains its label font and size");
        const rtf = new TextDecoder().decode(output);
        assert.ok(rtf.includes("\\levelstartat1"));
        assert.equal(rtf.split("\\ls1\\ilvl0").length, 3);
        let html = "";
        for await (const bytes of renderRtf(toByteSource(output), {format: "html", signal})) html += new TextDecoder().decode(bytes);
        for (const text of ["Alpha item", "Beta item"]) assert.ok(html.includes(`font-family:&#39;Arial&#39;;font-size:11pt">${text}</span>`), html);
        bodies.push(rtf.slice(rtf.indexOf("\\sectd")));
      } finally { await fs.destroy(); }
    }
    assert.equal(bodies[0], bodies[1], "changing the label family does not change body formatting");
  });
}
