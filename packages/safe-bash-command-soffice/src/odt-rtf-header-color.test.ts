import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand} from "./index.js";
import {rtfTextSteps} from "./rtf-text.js";

// Recorded LibreOffice WASM 24.8.8 (@matbee/libreoffice-converter 2.7.2)
// ODT -> RTF -> PDF: all three pages retain C02040 in the scoped span,
// or around the explicit black reset in the inherited paragraph style.
// The header-only pair has no footer/body color to populate the palette.
for (const fixture of ["color-span", "color-paragraph", "plain-span", "color-span-header-only", "plain-span-header-only"]) {
  it(`preserves recorded ${fixture} header colors in editable RTF`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-rtf-header-color/${fixture}.odt`, import.meta.url)));
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.odt", input);
      await writeFuseFile(fs, "/input.rtf", new TextEncoder().encode("previous output"));
      let diagnostic = "";
      const result = await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(["--headless", "--convert-to", "rtf", "/input.odt"]),
        signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: {async write() {}},
        stderr: {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}}
      });
      assert.equal(result.exitCode, 0, diagnostic);
      assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.rtf"]);

      const bytes = await readFuseFile(fs, "/input.rtf"), parser = rtfTextSteps(bytes.length);
      const groups = new Map<number, number>(), colors = new Map<number, number>();
      const actual: Record<"header" | "footer" | "body", [string, number][]> = {header: [], footer: [], body: []};
      const destinations = {header: 0, footer: 0};
      let story: keyof typeof actual = "body", pages = 1, step = parser.next();
      while (!step.done) {
        const event = step.value;
        let value: number | undefined;
        if (event.kind === "read") value = bytes[event.position];
        else if (event.kind === "group-write") groups.set(event.index, event.value);
        else if (event.kind === "group-read") value = groups.get(event.index);
        else if (event.kind === "color-write") colors.set(event.index, event.value);
        else if (event.kind === "color-read") value = colors.get(event.index);
        else if (event.kind === "header" || event.kind === "footer") {
          story = event.active ? event.kind : "body";
          if (event.active) destinations[event.kind]++;
        } else if (event.kind === "page-break") pages++;
        else if (event.kind === "text") {
          for (const char of event.value) if (char.trim()) actual[story].push([char, event.color]);
        }
        step = parser.next(value);
      }
      const characters = (runs: [string, number][]) => runs.flatMap(([text, color]) => [...text].filter(char => char.trim()).map(char => [char, color]));
      const outer = fixture === "color-paragraph" ? 0xc02040 : 0;
      const middle = fixture.startsWith("color-span") ? 0xc02040 : 0;
      assert.deepEqual(actual.header, characters([["HDR[First ", outer], ["Middle", middle], [" Last]", outer]]));
      assert.deepEqual(actual.footer, fixture.endsWith("header-only") ? [] : characters([["FTR[First ", outer], ["Middle", middle], [" Last]", outer]]));
      assert.deepEqual(actual.body, characters([["BODY 1BODY 2BODY 3", 0]]));
      assert.deepEqual(destinations, {header: 1, footer: fixture.endsWith("header-only") ? 0 : 1});
      assert.equal(pages, 3);
      assert.equal([...colors.values()].includes(0xc02040), fixture.startsWith("color"));
    } finally {await fs.destroy();}
  });
}
