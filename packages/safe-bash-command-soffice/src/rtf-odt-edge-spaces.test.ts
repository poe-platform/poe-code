import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import cases from "./fixtures/rtf-odt-edge-spaces.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
function text(node: XmlElement): string {
  if (node.name === "text:s") return " ".repeat(Number(node.attributes.find(a => a.name === "text:c")?.value ?? 1));
  if (node.name === "text:tab" || node.name === "w:tab") return "\t";
  if (node.name === "text:line-break" || node.name === "w:br") return "\n";
  return node.content.map(part => part.kind === "text" ? part.text : part.kind === "element" ? text(part) : "").join("");
}
function paragraphs(bytes: Uint8Array, format = "odt"): string[] {
  const root = parseXml(decode(readZipArchiveEntries(bytes).get(format === "odt" ? "content.xml" : "word/document.xml")), {retainContent: true});
  const result: string[] = [];
  const visit = (node: XmlElement) => {
    if (node.name === "text:p" || node.name === "w:p") result.push(text(node));
    else for (const child of node.children) visit(child);
  };
  visit(root);
  return result;
}
async function convert(rtf: string, route: "async" | "file" | "command" = "async") {
  const input = encode(rtf), original = input.slice(), files = new Map([["/source.rtf", input]]);
  const args = ["--headless", "--convert-to", "odt", "/source.rtf"];
  const fs = createMemoryFuseFileSystem();
  const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
  try {
    await writeFuseFile(fs, "/source.rtf", input);
    const result = route === "async" ? await runSofficeCli(args, files) : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : "conversion failed");
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/source.rtf"), original);
    return route === "async" ? files.get("/source.odt")! : await readFuseFile(fs, "/source.odt");
  } finally {await fs.destroy();}
}

// Recorded LibreOffice WASM 2.7.2 exports, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0.
for (const sample of cases) it(`retains recorded RTF paragraph-edge spaces in ODT: ${sample.name}`, async () => {
  assert.equal(createHash("sha256").update(sample.rtf).digest("hex"), sample.inputSHA256);
  const output = await convert(sample.rtf);
  assert.deepEqual(paragraphs(output), sample.paragraphs);
  const files = new Map([["/saved.odt", output]]);
  const result = await runSofficeCli(["--convert-to", "docx", "/saved.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  // Writer sections introduce empty boundary paragraphs on editable reread.
  assert.deepEqual(paragraphs(files.get("/saved.docx")!, "docx").filter(value => value !== ""), sample.paragraphs);
});
for (const route of ["file", "command"] as const) it(`retains both RTF paragraph edges through ${route}`, async () => {
  assert.deepEqual(paragraphs(await convert(String.raw`{\rtf1\ansi\dntblnsbdb  Alpha Beta  \par}`, route)), [" Alpha Beta  "]);
});
it("preserves edge spaces across styled runs, fields, empty paragraphs and storage pages", async () => {
  const long = "a".repeat(4095) + "é";
  const rtf = String.raw`{\rtf1\ansi\uc1\dntblnsbdb {\b  Bold}{\i  }\par  {\field{\*\fldinst HYPERLINK "https://example.com"}{\fldrslt Link}} \par   \par ${long.slice(0, -1)}\u233?  \par}`;
  assert.deepEqual(paragraphs(await convert(rtf)), [" Bold ", " Link ", "  ", long + "  "]);
});
it("keeps normal HTML edge-whitespace semantics", async () => {
  const files = new Map([["/source.html", encode("<p>  Alpha Beta  </p>")]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.html"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(paragraphs(files.get("/source.odt")!), ["Alpha Beta"]);
});
it("rejects synchronous ODT export without modifying existing files", () => {
  const input = encode(cases[1]!.rtf), saved = encode("previous output"), files = new Map([["/source.rtf", input], ["/source.odt", saved]]);
  const result = runSofficeCliSync(["--convert-to", "odt", "/source.rtf"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("requires the asynchronous"));
  assert.deepEqual([...files], [["/source.rtf", input], ["/source.odt", saved]]);
});
