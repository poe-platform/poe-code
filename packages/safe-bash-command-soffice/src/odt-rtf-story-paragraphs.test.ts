import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {renderRtf, tokenizeRtf} from "safe-bash-command-unrtf";
import {createSofficeCommand, readZipArchiveEntries} from "./index.js";
import recorded from "./fixtures/odt-rtf-story-paragraphs.json" with {type: "json"};

const inputs = readZipArchiveEntries(new Uint8Array(await readFile(new URL("./fixtures/odt-rtf-story-paragraphs.zip", import.meta.url))));
for (const sample of recorded.cases) it(`preserves recorded RTF story paragraphs and inline breaks: ${sample.name}`, async () => {
  const source = inputs.get(sample.name + ".odt")!;
  assert.equal(createHash("sha256").update(source).digest("hex"), sample.inputSha256);
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  try {
    await writeFuseFile(fs, "/input.odt", source);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "rtf", "--outdir", "/output", "/input.odt"]),
      signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), source);
    const output = await readFuseFile(fs, "/output/input.rtf");
    let depth = 0, storyDepth = 0, story: "header" | "footer" | undefined, paragraph = "", alignment = "left", pages = 1;
    const stories = {header: [] as string[], footer: [] as string[]};
    const counts = {header: 0, footer: 0};
    for await (const token of tokenizeRtf(toByteSource(output), {signal})) {
      if (token.kind === "open") depth++;
      if (token.kind === "control") {
        if (token.name === "header" || token.name === "footer") {
          story = token.name; storyDepth = depth; counts[story]++;
        }
        if (token.name === "page") pages++;
        if (story) {
          if (token.name === "pard" || token.name === "ql") alignment = "left";
          if (token.name === "qc") alignment = "center";
          if (token.name === "qr") alignment = "right";
          if (token.name === "line") paragraph += "\n";
          if (token.name === "par") {
            assert.equal(alignment, sample.alignment, story);
            stories[story].push(paragraph); paragraph = "";
          }
        }
      }
      if (token.kind === "byte" && story) paragraph += String.fromCharCode(token.byte);
      if (token.kind === "close") {
        if (depth === storyDepth) {assert.equal(paragraph, ""); story = undefined; storyDepth = 0;}
        depth--;
      }
    }
    assert.equal(depth, 0);
    assert.deepEqual(counts, {header: 1, footer: 1});
    assert.deepEqual(stories, {header: sample.header, footer: sample.footer});
    assert.equal(pages, 3);
    let body = "";
    for await (const bytes of renderRtf(toByteSource(output), {format: "text", signal})) body += new TextDecoder().decode(bytes);
    assert.deepEqual(body.split("\n").map(line => line.trim()).filter(Boolean), ["BODY 1", "BODY 2", "BODY 3"]);
  } finally {await fs.destroy();}
});
