import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {renderRtf, tokenizeRtf} from "safe-bash-command-unrtf";
import {createSofficeCommand} from "./index.js";
import recorded from "./fixtures/odt-rtf-header-size/expected.json" with {type: "json"};

for (const fixture of recorded.cases) it(`preserves ${fixture.name} header RTF sizes and matching footer`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-rtf-header-size/${fixture.name}.odt`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), fixture.sha256);
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  try {
    await writeFuseFile(fs, "/input.odt", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "rtf", "--outdir", "/output", "/input.odt"]),
      signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    const output = await readFuseFile(fs, "/output/input.rtf");
    let state: {story?: "header" | "footer"; size: number} = {size: 12};
    const stack: typeof state[] = [], stories: Record<"header" | "footer", [string, number][]> = {header: [], footer: []};
    const counts = {header: 0, footer: 0};
    let pages = 1;
    for await (const token of tokenizeRtf(toByteSource(output), {signal})) {
      if (token.kind === "open") {stack.push(state); state = {...state};}
      else if (token.kind === "close") state = stack.pop()!;
      else if (token.kind === "control") {
        if (token.name === "header" || token.name === "footer") {
          state.story = token.name;
          counts[token.name]++;
        }
        if (token.name === "plain") state.size = 12;
        if (token.name === "fs") state.size = token.parameter! / 2;
        if (token.name === "page") pages++;
      } else if (token.kind === "byte" && state.story) {
        stories[state.story].push([String.fromCharCode(token.byte), state.size]);
      }
    }
    assert.equal(stack.length, 0);
    assert.deepEqual(counts, {header: 1, footer: 1}, "one repeating destination per story");
    assert.equal(pages, fixture.pages);
    for (const kind of ["header", "footer"] as const) {
      // Recorded WASM rereads establish sizes for every character, including the
      // normal reset and restoration after Middle. Run boundaries may differ.
      const expected = fixture[kind].flatMap(([text, size]) => [...String(text)].map(char => [char, size]));
      assert.deepEqual(stories[kind], expected, kind);
    }
    let body = "";
    for await (const bytes of renderRtf(toByteSource(output), {format: "text", signal})) body += new TextDecoder().decode(bytes);
    assert.deepEqual(body.split("\n").map(line => line.trim()).filter(Boolean), ["BODY 1", "BODY 2", "BODY 3"]);
  } finally {await fs.destroy();}
});
