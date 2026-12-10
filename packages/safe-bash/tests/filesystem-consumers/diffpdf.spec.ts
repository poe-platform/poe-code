import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, test } from "vitest";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { Shell } from "@poe-platform/safe-bash";
import { createDiffpdfCommand, diffpdfCommands } from "safe-bash-command-diffpdf";

function pdf(text: string, x = 10) {
  const doc = PdfDocument.create(); doc.addPage([100, 100]).drawText(text, { x, y: 50, size: 10 }); return doc.save();
}

test("both aliases work through Shell and registration preflights collisions", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a.pdf", pdf("Old")); await writeFuseFile(fs, "/b.pdf", pdf("New"));
  const shell = new Shell({ fs, cwd: "/" }).use(diffpdfCommands());
  try {
    for (const name of ["diffpdf", "pdfdiff"]) {
      expect(await shell.exec(`${name} a.pdf b.pdf`)).toMatchObject({ exitCode: 1, stdout: "Page 1 differs (text)\n" });
    }
  } finally { await shell.dispose(); }
  const collision = new Shell({ fs, cwd: "/" });
  collision.commands.register({ ...createDiffpdfCommand(), name: "pdfdiff" });
  try {
    expect(() => diffpdfCommands().setup(collision)).toThrow("already registered: pdfdiff");
    expect(collision.commands.has("diffpdf")).toBe(false);
    await diffpdfCommands({ replace: true }).setup(collision);
    expect(collision.commands.has("diffpdf")).toBe(true);
  } finally { await collision.dispose(); }
});
