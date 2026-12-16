import assert from "node:assert/strict";
import test from "node:test";
import {createStoredZipArchive} from "@poe-code/office-package/zip-sync";
import {readFuseFile, writeFuseFile} from "@poe-code/safe-fs/runtime-core";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {Shell} from "../../src/shell/index.js";
import {pandocCommands} from "../../src/commands/pandoc/index.js";

test("published pandoc preserves structured DOCX math through shell pipelines", async () => {
  const encode = (text: string) => new TextEncoder().encode(text);
  const input = createStoredZipArchive({
    "[Content_Types].xml": encode('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'),
    "_rels/.rels": encode('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'),
    "word/document.xml": encode('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><w:body><w:p><m:oMath><m:rad><m:deg/><m:e><m:m><m:mr><m:e><m:r><m:t>x</m:t></m:r></m:e></m:mr></m:m></m:e></m:rad></m:oMath></w:p><w:p><m:oMath><m:f><m:num><m:r><m:t>1</m:t></m:r></m:num><m:den><m:r><m:t>2</m:t></m:r></m:den></m:f></m:oMath></w:p></w:body></w:document>')
  });
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({fs}).use(pandocCommands());
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = await shell.exec("pandoc /input.docx -t json --fail-if-warnings | pandoc -f json -t markdown");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "$\\sqrt{\\begin{matrix}x\\end{matrix}}$\n\n$\\frac{1}{2}$\n");
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  } finally {await shell.dispose(); await fs.destroy();}
});
