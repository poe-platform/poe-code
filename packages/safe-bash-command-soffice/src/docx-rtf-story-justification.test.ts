import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand} from "./index.js";
import {rtfTextSteps} from "./rtf-text.js";

// Recorded @matbee/libreoffice-converter 2.7.2 WASM, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0: the two target paragraphs
// use qj, including inherited both; Reset stays ql. Reopened target first
// lines stretch to the right edge while final lines and Reset stay short.
// Ordinary justification is qj, not qd (which also stretches final lines).
for (const kind of ["header", "footer"] as const)
for (const alignment of ["both", "inherited-both", "left", "center", "right"] as const)
it(`retains editable ${kind} ${alignment} alignment and the explicit left reset`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-story-justification/story-alignment-${kind}-Courier-New-${alignment}.docx`, import.meta.url)));
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const result = await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "rtf", "/input.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, stderr);
    const output = await readFuseFile(fs, "/input.rtf"), rtf = new TextDecoder().decode(output);
    assert.ok(rtf.includes("\\fnil Courier New;}"));
    assert.ok(!rtf.includes("\\qd"), "ordinary justification must not stretch the final line");
    const parser = rtfTextSteps(output.length), groups = new Map<number, number>(), colors = new Map<number, number>();
    const actual: [string, string, string | undefined][] = [];
    let story = "body", step = parser.next();
    while (!step.done) {
      const event = step.value;
      let value: number | undefined;
      if (event.kind === "read") value = output[event.position];
      else if (event.kind === "group-write") groups.set(event.index, event.value);
      else if (event.kind === "group-read") value = groups.get(event.index);
      else if (event.kind === "color-write") colors.set(event.index, event.value);
      else if (event.kind === "color-read") value = colors.get(event.index);
      else if (event.kind === "header" || event.kind === "footer") story = event.active ? event.kind : "body";
      else if (event.kind === "text") for (const char of event.value) if (char.trim()) {
        assert.equal(event.size, 12);
        assert.equal(event.color, story === kind ? 0x3466a3 : 0);
        actual.push([story, char, event.alignment]);
      }
      step = parser.next(value);
    }
    const targetAlignment = alignment === "left" ? undefined : alignment === "inherited-both" ? "both" : alignment;
    const target = "Alpha beta gamma delta epsilon zeta eta theta.";
    const expected: [string, string, string | undefined][] = [
      [kind, target, targetAlignment], [kind, "Reset", undefined], [kind, target, targetAlignment],
      ["body", "Body beforeBody after", undefined]
    ];
    assert.deepEqual(actual, expected.flatMap(([destination, text, align]) =>
      [...text].filter(char => char.trim()).map(char => [destination, char, align])));
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.rtf"]);
  } finally {await fs.destroy();}
});
