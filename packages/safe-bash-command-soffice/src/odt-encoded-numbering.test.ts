import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/odt-encoded-numbering.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
async function convert(input: Uint8Array, route: "command" | "file" | "async" | "sync", filter = "Text (encoded)") {
  const args = ["--headless", "--convert-to", `txt:${filter}:UTF8`, "--outdir", "/output", "/input.odt"];
  if (route === "sync" || route === "async") {
    const files = new Map([["/input.odt", input.slice()]]);
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.odt"), input);
    return files.get("/output/input.txt")!;
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    let diagnostic = "";
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) :
      await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "output"]);
    return await readFuseFile(fs, "/output/input.txt");
  } finally {await fs.destroy();}
}

for (const sample of reference.cases) it(`matches recorded encoded ODT numbering: ${sample.name}`, async () => {
  const input = new Uint8Array(Buffer.from(sample.inputBase64, "base64"));
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  assert.deepEqual(await convert(input, "command"), encode(sample.expected));
  assert.deepEqual(await convert(input, "command", "Text"), encode(sample.expected));
});

for (const route of ["file", "async", "sync"] as const) it(`retains encoded Roman labels through the ${route} API`, async () => {
  const sample = reference.cases.at(-1)!;
  assert.deepEqual(await convert(new Uint8Array(Buffer.from(sample.inputBase64, "base64")), route), encode(sample.expected));
});

const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"';
function document(body: string, levels: string, external = false) {
  const styles = `<text:list-style style:name="L">${levels}</text:list-style>`;
  return createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles>${external ? "" : styles}</office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${ns}><office:styles>${external ? styles : ""}</office:styles></office:document-styles>`)
  });
}
for (const external of [false, true]) it(`retains prefixes and labels only the first paragraph of each item (external styles=${external})`, async () => {
  const input = document('<text:p>Before</text:p><text:list text:style-name="L"><text:list-header><text:p>Header</text:p></text:list-header><text:list-item><text:p>First</text:p><text:p>Continued</text:p><text:list><text:list-item><text:p>Nested</text:p></text:list-item></text:list><text:p>Resumed</text:p></text:list-item><text:list-item text:start-value="8"><text:p/></text:list-item><text:list-item><text:p>Next</text:p></text:list-item></text:list><text:p>After</text:p>',
    '<text:list-level-style-number text:level="1" style:num-format="1" style:num-prefix="(" style:num-suffix=")" text:start-value="3"/><text:list-level-style-number text:level="2" style:num-format="a" style:num-suffix=")"/>', external);
  assert.deepEqual(await convert(input, "command"), encode("\uFEFFBefore\nHeader\n    (3) First\nContinued\n        a) Nested\nResumed\n    (8) \n    (9) Next\nAfter\n"));
});

it("applies the selected line ending after rendering the labels", () => {
  const sample = reference.cases[0]!, input = new Uint8Array(Buffer.from(sample.inputBase64, "base64"));
  const files = new Map([["/input.odt", input.slice()]]);
  const result = runSofficeCliSync(["--convert-to", "txt:Text (encoded):UTF8,CRLF", "/input.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/input.txt"), encode(sample.expected.split("\n").join("\r\n")));
  assert.deepEqual(files.get("/input.odt"), input);
});

it("rejects invalid counters and excessive list depth without replacing output", () => {
  const levels = '<text:list-level-style-number text:level="1" style:num-format="1"/>';
  const bodies = ["-1", "1.5", "NaN", "9007199254740992"].map(start =>
    `<text:list text:style-name="L"><text:list-item text:start-value="${start}"><text:p>Item</text:p></text:list-item></text:list>`);
  bodies.push('<text:list text:style-name="L"><text:list-item>'.repeat(65) + '<text:p>Deep</text:p>' + '</text:list-item></text:list>'.repeat(65));
  for (const body of bodies) {
    const input = document(body, levels), previous = encode("previous TXT");
    const files = new Map([["/input.odt", input.slice()], ["/input.txt", previous.slice()]]);
    const result = runSofficeCliSync(["--convert-to", "txt:Text (encoded):UTF8", "/input.odt"], files);
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes("ODT list"), result.stderr);
    assert.deepEqual([...files], [["/input.odt", input], ["/input.txt", previous]]);
  }
});

for (const mode of ["cancel", "input-limit", "output-limit"] as const) it(`keeps numbered encoded output atomic on ${mode}`, async () => {
  const input = new Uint8Array(Buffer.from(reference.cases[0]!.inputBase64, "base64")), previous = encode("previous TXT");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    await writeFuseFile(fs, "/input.txt", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "txt:Text (encoded):UTF8", "/input.odt"], {
      filesystem: fs, signal: controller.signal,
      limits: mode === "output-limit" ? {maxOutputBytes: 10} : mode === "input-limit" ? {maxInputBytes: input.length - 1} : {},
      inputBudget: {check() {if (mode === "cancel") controller.abort();}}, stdout: {async write() {}}, stderr: {async write() {}}
    }));
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.txt"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.txt"]);
  } finally {await fs.destroy();}
});
