import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

for (const route of ["command", "file", "sync", "async"] as const) {
  for (const [extension, source] of [
    ["txt", "# Literal marker\nNormal line\n"],
    ["txt", "Plain text marker\nSecond line\n"],
    ["txt", "# Literal marker\r\n## Multiple hashes\r\n  # Indented marker\r\n\t# Tab marker\r\nNormal line\r\n"],
    ["md", "# Heading\nNormal line\n"]
  ] as const) it(`preserves ${extension} hash semantics in PDF through ${route}: ${JSON.stringify(source)}`, async () => {
    const input = new TextEncoder().encode(source), path = `/input.${extension}`;
    const fs = createMemoryFuseFileSystem(), files = new Map([[path, input.slice()]]);
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", path];
    let diagnostic = "";
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
    try {
      await writeFuseFile(fs, path, input);
      const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
        : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr})
        : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
          ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : diagnostic);
      assert.deepEqual(await readFuseFile(fs, path), input);
      assert.deepEqual(files.get(path), input);
      const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/output/input.pdf")! : await readFuseFile(fs, "/output/input.pdf"));
      const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
      const expected = extension === "md" ? source.slice(2) : source;
      assert.equal(glyphs.map(g => g.unicode.trim()).join(""), [...expected].filter(character => character.trim()).join(""));
      const body = glyphs.at(-1)!;
      assert.ok(glyphs.length > 0);
      if (extension === "txt") {
        assert.ok(glyphs.every(g => g.fontSize === body.fontSize && g.fontName === body.fontName), "Literal hash lines must use ordinary text styling");
        assert.ok(!body.fontName?.includes("Bold"));
      } else {
        assert.ok(glyphs[0]!.fontSize > body.fontSize);
        assert.ok(glyphs[0]!.fontName?.includes("Bold"));
      }
    } finally { await fs.destroy(); }
  });
}
