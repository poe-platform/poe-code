import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const fixtures = new URL("./fixtures/docx-restart-parity/", import.meta.url);
const reference: {cases: {input: string; filter: string; pages: {text: string[]; size: number[]}[]}[]} = JSON.parse(readFileSync(new URL("reference.json", fixtures), "utf8"));
type Route = "command" | "sync" | "async" | "file";
async function convert(input: Uint8Array, filter: string, route: Route) {
  const original = Uint8Array.from(input), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", filter, "/input.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); }}};
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const retained = route === "command" || route === "file";
    assert.equal(Buffer.compare(retained ? await readFuseFile(fs, "/input.docx") : files.get("/input.docx")!, original), 0);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), retained ? ["input.docx", "input.pdf"] : ["input.docx"]);
    return PdfDocument.load(retained ? await readFuseFile(fs, "/input.pdf") : files.get("/input.pdf")!);
  } finally { await fs.destroy(); }
}

// The command and synchronous SDK have distinct renderers; the other APIs share them.
for (const route of ["command", "sync"] as const) for (const fixture of reference.cases)
it(`matches recorded WASM restart parity (${route}, ${fixture.input}, ${fixture.filter})`, async () => {
  const pdf = await convert(readFileSync(new URL(fixture.input, fixtures)), fixture.filter, route);
  assert.equal(pdf.pageCount, fixture.pages.length);
  for (const [index, expected] of fixture.pages.entries()) {
    const page = pdf.getPage(index);
    assert.deepEqual(page.extractText().trim().split("\n").filter(Boolean).sort(), [...expected.text].sort());
    assert.deepEqual([page.width, page.height], expected.size);
    if (!expected.text.length) assert.equal(page.getContentAst().length, 0, "automatic parity page must have no content");
  }
});
for (const route of ["async", "file"] as const) it(`retains restart totals through the ${route} SDK`, async () => {
  const fixture = reference.cases.find(entry => entry.input === "first-1-second-2.docx" && entry.filter === "pdf")!;
  const pdf = await convert(readFileSync(new URL(fixture.input, fixtures)), fixture.filter, route);
  assert.equal(pdf.pageCount, 4);
  assert.deepEqual(pdf.getPage(2).extractText().trim().split("\n").filter(Boolean).sort(), [...fixture.pages[2]!.text].sort());
});
