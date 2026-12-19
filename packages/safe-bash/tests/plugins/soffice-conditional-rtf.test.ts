import assert from "node:assert/strict";
import {test} from "node:test";
import {createStoredZipArchive, runSofficeCli} from "../../src/commands/soffice/index.js";

test("bundled soffice retains editable body IF fields in RTF", async () => {
  const input = createStoredZipArchive({
    "word/document.xml": new TextEncoder().encode('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:fldSimple w:instr="IF 1 &lt; 2 &quot;Approved branch&quot; &quot;Rejected branch&quot;"><w:r><w:t>Old result</w:t></w:r></w:fldSimple></w:p></w:body></w:document>')
  });
  const files = new Map([["/input.docx", input]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "rtf", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const output = new TextDecoder().decode(files.get("/input.rtf"));
  assert.ok(output.includes('{\\*\\fldinst IF 1 < 2 "Approved branch" "Rejected branch"}'), output);
  assert.ok(output.includes("Old result"));
  assert.deepEqual(files.get("/input.docx"), input);
});
