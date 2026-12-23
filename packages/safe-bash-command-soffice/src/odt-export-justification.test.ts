import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { tokenizeRtf } from "safe-bash-command-unrtf";
import { createSofficeCommand, readZipArchiveEntries, runSofficeFileCli } from "./index.js";
import { rtfTextSteps } from "./rtf-text.js";
import reference from "./fixtures/odt-export-justification/reference.json" with {type: "json"};

function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}

for (const format of ["docx", "rtf"] as const) {
  for (const fixture of reference.cases) it(`preserves recorded ODT ${fixture.name} alignment in ${format}`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-export-justification/${fixture.name}.odt`, import.meta.url)));
    assert.equal(createHash("sha256").update(input).digest("hex"), fixture.inputSha256);
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.odt", input);
      let diagnostic = "";
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(["--headless", "--convert-to", format, "/input.odt"]),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
        stderr: {async write(bytes) { diagnostic += new TextDecoder().decode(bytes); }}
      });
      assert.equal(result.exitCode, 0, diagnostic);
      assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
      const output = await readFuseFile(fs, `/input.${format}`);
      if (format === "docx") {
        const parts = readZipArchiveEntries(output);
        const paragraphs = [...elements(parseXml(new TextDecoder().decode(parts.get("word/document.xml"))))].filter(node => node.localName === "p");
        assert.deepEqual(paragraphs.map(p => p.children.find(n => n.localName === "pPr")?.children.find(n => n.localName === "jc")?.attributes.find(a => a.localName === "val")?.value), fixture.alignment);
        assert.deepEqual(paragraphs.map(p => [...elements(p)].filter(n => n.localName === "t").map(n => n.text).join("")), reference.texts);
        const runs = paragraphs.flatMap(p => [...elements(p)].filter(n => n.localName === "r").flatMap(n => n.children.filter(child => child.localName === "rPr")));
        assert.ok(runs.length > 0);
        for (const run of runs) {
          assert.equal(run.children.find(n => n.localName === "sz")?.attributes.find(a => a.localName === "val")?.value, "36");
          assert.equal(run.children.find(n => n.localName === "color")?.attributes.find(a => a.localName === "val")?.value.toUpperCase(), "3466A3");
        }
      } else {
        const controls: string[] = [];
        for await (const token of tokenizeRtf(toByteSource(output), {signal: new AbortController().signal})) {
          if (token.kind === "control" && ["ql", "qc", "qr", "qj", "qd"].includes(token.name)) controls.push(token.name);
        }
        assert.deepEqual(controls, fixture.alignment.map(value => value === "distribute" ? "qd" : value === "both" ? "qj" : value === "right" ? "qr" : value === "center" ? "qc" : "ql"));
        const groups = new Map<number, number>(), colors = new Map<number, number>(), parser = rtfTextSteps(output.length);
        const paragraphs = [""];
        let step = parser.next();
        while (!step.done) {
          const event = step.value;
          let value: number | undefined;
          if (event.kind === "read") value = output[event.position];
          else if (event.kind === "group-write") groups.set(event.index, event.value);
          else if (event.kind === "group-read") value = groups.get(event.index);
          else if (event.kind === "color-write") colors.set(event.index, event.value);
          else if (event.kind === "color-read") value = colors.get(event.index);
          else if (event.kind === "text") {
            if (event.paragraphEnd) paragraphs.push("");
            else {
              // The text reader does not interpret qd; the exported controls are checked above.
              if (fixture.alignment[paragraphs.length - 1] !== "distribute") assert.equal(event.alignment ?? "left", fixture.alignment[paragraphs.length - 1]);
              assert.equal(event.size, 18);
              assert.equal(event.color, 0x3466a3);
              paragraphs[paragraphs.length - 1] += event.value;
            }
          }
          step = parser.next(value);
        }
        assert.deepEqual(paragraphs.filter(Boolean), reference.texts);
      }
    } finally { await fs.destroy(); }
  });

  for (const mode of ["cancel", "output-limit"] as const) it(`preserves existing ${format} output on justified export ${mode}`, async () => {
    const input = new Uint8Array(await readFile(new URL("./fixtures/odt-export-justification/arial-distributed-inherited.odt", import.meta.url)));
    const fs = createMemoryFuseFileSystem(), controller = new AbortController(), previous = new TextEncoder().encode("previous output");
    try {
      await writeFuseFile(fs, "/input.odt", input);
      await writeFuseFile(fs, `/input.${format}`, previous);
      await assert.rejects(runSofficeFileCli(["--convert-to", format, "/input.odt"], {
        filesystem: fs, signal: controller.signal, limits: mode === "output-limit" ? {maxOutputBytes: 10} : {},
        inputBudget: {check() { if (mode === "cancel") controller.abort(); }}, stdout: {async write() {}}, stderr: {async write() {}}
      }));
      assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
      assert.deepEqual(await readFuseFile(fs, `/input.${format}`), previous);
    } finally { await fs.destroy(); }
  });
}
