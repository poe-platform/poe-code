import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import measurements from "./fixtures/docx-sharp-s/metrics.json" with {type: "json"};

// Recorded LibreOffice WASM 24.8.8.0, converter 2.7.2, core
// d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1. Inputs omit unused stylesWithEffects.
for (const sample of measurements) for (const route of ["command", "file", "async", "sync"] as const) {
  if (route !== "command" && !sample.name.endsWith("-none") && !sample.name.endsWith("german-1")) continue;
  if ((route === "file" || route === "async") && !["body-smallCaps-none", "footnote-german-1"].includes(sample.name)) continue;
  it(`matches sharp-s display glyphs and following text: ${sample.name} (${route})`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-sharp-s/${sample.name}.docx`, import.meta.url)));
    const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
    let largestRead = 0, stderr = "";
    const filesystem = {...fs, async read(...args: Parameters<typeof fs.read>) {
      largestRead = Math.max(largestRead, args[3]); return fs.read(...args);
    }};
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const args = ["--convert-to", "pdf", "/input.docx"];
    try {
      await writeFuseFile(fs, "/input.docx", input);
      const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
        : route === "file" ? await runSofficeFileCli(args, {filesystem, ...io})
        : await createSofficeCommand().execute({fs: filesystem, cwd: "/", command: "soffice", env: {}, signal: new AbortController().signal, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
      assert.deepEqual(files.get("/input.docx"), original);
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
      if (route === "command" || route === "file") assert.ok(largestRead > 0 && largestRead <= 16384);
      const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
      const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs.filter(g => g.unicode.trim());
      const expected = sample.glyphs.filter(g => g.text.trim()), text = glyphs.map(g => g.unicode).join("");
      const wanted = expected.map(g => g.text).join(""), start = text.indexOf(wanted);
      assert.ok(start >= 0, `expected ${wanted} in ${text}`);
      for (const [i, reference] of expected.entries()) {
        const actual = glyphs[start + i]!;
        assert.ok(Math.abs(actual.fontSize - reference.size) < 0.001, `${actual.unicode} size`);
        assert.ok(Math.abs(actual.advanceWidth - reference.width) < 0.04, `${actual.unicode} advance: ${actual.advanceWidth} expected ${reference.width}`);
        assert.ok(Math.abs(actual.matrix[4] - reference.x) < 0.3, `${actual.unicode} x: ${actual.matrix[4]} expected ${reference.x}`);
        assert.ok(Math.abs(actual.baselineY - glyphs[start]!.baselineY - (expected[0]!.y - reference.y)) < 0.3, `${actual.unicode} y: ${actual.baselineY} expected ${reference.y}`);
      }
    } finally {await fs.destroy();}
  });
}

for (const route of ["command", "file", "async", "sync"] as const) for (const failure of ["output limit", "cancellation", "invalid input"] as const) {
  if (route === "sync" && failure !== "invalid input" || route === "async" && failure === "output limit") continue;
  it(`preserves sharp-s input and atomic output on ${failure} (${route})`, async () => {
    const source = new Uint8Array(await readFile(new URL("./fixtures/docx-sharp-s/body-smallCaps-none.docx", import.meta.url)));
    const input = failure === "invalid input" ? source.subarray(0, 32) : source;
    const original = input.slice(), previous = new TextEncoder().encode("previous PDF"), fs = createMemoryFuseFileSystem();
    const files = new Map([["/input.docx", input], ["/input.pdf", previous]]), controller = new AbortController();
    const limits = failure === "output limit" ? {maxOutputBytes: 10} : {};
    if (failure === "cancellation") controller.abort();
    const args = ["--convert-to", "pdf", "/input.docx"], io = {stdout: {async write() {}}, stderr: {async write() {}}};
    try {
      await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
      const execute = async () => route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? runSofficeCli(args, files, "/", {signal: controller.signal})
        : route === "file" ? runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, limits, ...io})
        : createSofficeCommand({limits}).execute({fs, cwd: "/", command: "soffice", env: {}, signal: controller.signal, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
      if (failure === "invalid input") assert.notEqual((await execute()).exitCode, 0);
      else await assert.rejects(execute, failure === "cancellation" ? {name: "AbortError"} : {message: "Output byte limit exceeded"});
      assert.deepEqual(files.get("/input.docx"), original);
      assert.deepEqual(files.get("/input.pdf"), previous);
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
      assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
    } finally {await fs.destroy();}
  });
}
