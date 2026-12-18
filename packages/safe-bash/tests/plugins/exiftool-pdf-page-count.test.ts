import assert from "node:assert/strict";
import { test } from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";
import { printfCommands } from "../../src/commands/printf/index.js";

test("bundled exiftool ignores page dictionaries inside PDF content streams", async t => {
  const decoy = "<< /Type /Pages /Count 99 >>";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Contents 4 0 R >>",
    `<< /Length ${decoy.length} >>\nstream\n${decoy}\nendstream`,
  ];
  let pdf = "%PDF-1.7\n";
  const entries = ["0000000000 65535 f \n"];
  for (const [index, object] of objects.entries()) {
    entries.push(`${String(pdf.length).padStart(10, "0")} 00000 n \n`);
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  const startxref = pdf.length;
  pdf += `xref\n0 5\n${entries.join("")}trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n${startxref}\n%%EOF\n`;
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.pdf", new TextEncoder().encode(pdf));
  const shell = new Shell({ fs }).use(exiftoolCommands()).use(printfCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("exiftool -j -PageCount /input.pdf");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), [{ SourceFile: "/input.pdf", PageCount: 1 }]);
  const substitution = await shell.exec('count=$(exiftool -s3 -PageCount /input.pdf); printf "%s" "$count"');
  assert.equal(substitution.exitCode, 0, substitution.stderr);
  assert.equal(substitution.stdout, "1");
});
