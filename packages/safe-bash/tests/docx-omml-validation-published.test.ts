import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { writeArchive } from "safe-bash-docx-engine";
import { createDocxCommand } from "../src/commands/docx/index.js";

test("bundled docx rejects unknown OMML matrix names and accepts the corrected matrix", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const name of ["mtx", "m"]) {
      const parts = {
        "[Content_Types].xml": '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
        "_rels/.rels": '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="main" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
        "word/document.xml": `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><w:body><w:p><m:oMath><m:${name}><m:${name}Pr/><m:mr><m:e><m:r><m:t>α</m:t></m:r></m:e></m:mr></m:${name}></m:oMath></w:p></w:body></w:document>`
      };
      const chunks: Uint8Array[] = [];
      const signal = new AbortController().signal;
      await writeArchive({ comment: new Uint8Array(), members: Object.entries(parts).map(([name, xml]) => ({
        name, bytes: new TextEncoder().encode(xml), directory: false, modified: new Date(0)
      })) }, { async write(bytes) { chunks.push(bytes.slice()); } }, { order: "name", compression: "store" }, { signal });
      const input = Buffer.concat(chunks);
      await writeFuseFile(fs, "/input.docx", input);
      let stdout = "", stderr = "";
      const result = await createDocxCommand().execute({ fs, cwd: "/", env: {}, command: "docx", signal,
        ...createCommandArguments(["validate", "/input.docx", "--json"]), stdin: toByteSource(""),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), new Uint8Array(input));
      const report = JSON.parse(stdout);
      assert.equal(report.ok, name === "m", stderr);
      assert.equal(result.exitCode === 0, name === "m", stderr);
      if (name === "mtx") {
        assert.equal(report.data, null);
        assert.deepEqual(report.errors.map(({ code, part }: { code: string; part: string }) => ({ code, part })), [
          { code: "invalid-package", part: "/word/document.xml" },
          { code: "invalid-package", part: "/word/document.xml" }
        ]);
        assert.ok(report.errors[1].location.endsWith("/mtx[1]/mtxPr[1]"));
        assert.ok(report.errors[1].message.includes("Unknown OMML element"));
      } else {
        assert.equal(report.data.valid, true);
        assert.deepEqual(report.data.diagnostics, []);
      }
    }
  } finally { await fs.destroy(); }
});
