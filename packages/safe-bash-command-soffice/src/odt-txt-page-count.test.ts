import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
function document(body: string, small = false) {
  return createStoredZipArchive({
    "content.xml": encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"><office:automatic-styles><style:style style:name="Break" style:family="paragraph"><style:paragraph-properties fo:break-before="page"/></style:style></office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`),
    ...(small ? {"styles.xml": encode('<office:document-styles xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"><office:automatic-styles><style:page-layout style:name="Small"><style:page-layout-properties fo:page-width="300pt" fo:page-height="80pt" fo:margin="20pt"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="Small"/></office:master-styles></office:document-styles>')} : {})
  });
}
async function convert(input: Uint8Array, maxOutputBytes?: number) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const previous = encode("previous output");
    if (maxOutputBytes !== undefined) await writeFuseFile(fs, "/input.txt", previous);
    let diagnostic = "";
    const operation = createSofficeCommand({limits: maxOutputBytes === undefined ? {} : {maxOutputBytes}}).execute({
      command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "txt", "/input.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}}
    });
    if (maxOutputBytes === undefined) assert.equal((await operation).exitCode, 0, diagnostic);
    else await assert.rejects(async () => operation, RangeError);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    const output = await readFuseFile(fs, "/input.txt");
    if (maxOutputBytes !== undefined) assert.deepEqual(output, previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.txt"]);
    return new TextDecoder().decode(output);
  } finally {await fs.destroy();}
}

for (const [fixture, expected] of [["odt-body-pagecount", "Total: 1"], ["odt-rtf-two-pagecount", "Total: 2\nTotal: 2"]]) {
  it(`expands total pages in supplied ${fixture} TXT export`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/${fixture}.odt`, import.meta.url)));
    assert.equal((await convert(input)).trim(), expected);
  });
}
it("uses the final three-page total in earlier fields and preserves literal text", async () => {
  const input = document('<text:p>Total:<text:page-count>99</text:page-count> Literal:99</text:p><text:p>Ordinary paragraph &amp; café</text:p><text:p text:style-name="Break">Total:<text:page-count/></text:p><text:p text:style-name="Break">Final page</text:p>');
  assert.equal(await convert(input), "Total:3 Literal:99\nOrdinary paragraph & café\nTotal:3\nFinal page\n");
});
it("replaces empty and nested cached totals without changing current-page fields", async () => {
  const input = document('<text:p>Empty:<text:page-count/> Nested:<text:span><text:page-count><text:span>99</text:span></text:page-count></text:span> Again:<text:page-count></text:page-count> Current:<text:page-number>99</text:page-number> Literal:99</text:p>');
  assert.equal(await convert(input), "Empty:1 Nested:1 Again:1 Current:1 Literal:99\n");
});
it("counts automatic pagination beyond nine pages before expanding the first field", async () => {
  const input = document(Array.from({length: 30}, () => '<text:p>Total:<text:page-count>99</text:page-count> Literal:99</text:p>').join(""), true);
  assert.equal(await convert(input), Array.from({length: 30}, () => "Total:10 Literal:99").join("\n") + "\n");
});
it("preserves ordinary TXT paragraphs without page fields", async () => {
  assert.equal(await convert(document("<text:p>99 &amp; café</text:p><text:p>Ordinary paragraph</text:p>")), "99 & café\nOrdinary paragraph\n");
});
it("preserves existing output and source when expanded TXT exceeds the output budget", async () => {
  await convert(document('<text:p>Total:<text:page-count>99</text:page-count> Literal:99</text:p>'), 1);
});

it("expands total-page fields in a table before the final page", async () => {
  const input = document('<text:p>First</text:p><table:table><table:table-row><table:table-cell><text:p>Total:<text:page-count>99</text:page-count> Literal:99</text:p></table:table-cell></table:table-row></table:table><text:p text:style-name="Break">Second</text:p><text:p text:style-name="Break">Final</text:p>');
  assert.equal(await convert(input), "First\nTotal:3 Literal:99\nSecond\nFinal\n");
});
