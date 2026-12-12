import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const target = "https://example.com/retained?q=1#target";
const second = "https://example.com/second?a=1&b=2#part";

// Recorded LibreOffice WASM 24.8.8 controls: ancestor green yields to the
// hyperlink style; colors on the anchor or its descendants still override it.
for (const ancestor of ["p", "span"] as const) for (const route of ["command", "file", "async", "sync"] as const) {
  test(`HTML link colors override the ${ancestor} ancestor without changing link bounds (${route})`, async () => {
    const content = `Before <a href="${target}">Tar<span>get</span><span style="color:green">Inner</span>Restored</a> Between ` +
      `<a href="${second.replaceAll("&", "&amp;")}">Second</a> After ` +
      `<a href="${target}" style="color:red">Red</a> ` +
      `<a href="${target}" style="color:black;text-decoration:none">Black</a> ` +
      `<a href="${target}" class="red">Class</a> ` +
      '<a name="bookmark">Bookmark</a> End';
    const input = new TextEncoder().encode('<style>.red {color:red}</style>' +
      (ancestor === "p" ? `<p style="font-family:Arial;font-size:18pt;color:green">${content}</p>` :
        `<p style="font-family:Arial;font-size:18pt"><span style="color:green">${content}</span></p>`));
    const original = input.slice(), files = new Map([["/input.html", input]]), fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.html", input);
      const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.html"];
      const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { assert.fail(new TextDecoder().decode(bytes)); }}};
      const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files) :
        route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) :
        await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
          signal: new AbortController().signal, stdin: toByteSource(""), ...io});
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : undefined);
      assert.deepEqual(await readFuseFile(fs, "/input.html"), original);
      assert.deepEqual(files.get("/input.html"), original);
      const output = route === "command" || route === "file" ? await readFuseFile(fs, "/output/input.pdf") : files.get("/output/input.pdf")!;
      const display = PdfDocument.load(output).getPage(0).evaluateDisplayList();
      const glyphs = display.glyphs.filter(glyph => glyph.unicode.trim());
      const runs = [
        ["Before", [0, 128, 0], undefined], ["Target", [0, 0, 128], target],
        ["Inner", [0, 128, 0], target], ["Restored", [0, 0, 128], target],
        ["Between", [0, 128, 0], undefined], ["Second", [0, 0, 128], second],
        ["After", [0, 128, 0], undefined], ["Red", [255, 0, 0], target],
        ["Black", [0, 0, 0], target], ["Class", [255, 0, 0], target],
        ["BookmarkEnd", [0, 128, 0], undefined]
      ] as const;
      assert.equal(glyphs.map(glyph => glyph.unicode).join(""), runs.map(([text]) => text).join(""));
      let offset = 0;
      for (const [text, color, uri] of runs) {
        for (const glyph of glyphs.slice(offset, offset + text.length)) {
          assert.deepEqual([glyph.color.r, glyph.color.g, glyph.color.b].map(channel => Math.round(channel * 255)), color, text);
          assert.equal(glyph.fontSize, 18, text);
          assert.equal(glyph.fontName, glyphs[0]!.fontName, text);
          const x = (glyph.bbox[0] + glyph.bbox[2]) / 2, y = (glyph.bbox[1] + glyph.bbox[3]) / 2;
          const hits = display.annotations.filter(annotation => x > annotation.rect[0] && x < annotation.rect[2] &&
            y > annotation.rect[1] && y < annotation.rect[3]);
          assert.deepEqual(hits.map(annotation => annotation.uri), uri ? [uri] : [], `hit area for ${text}: ${glyph.unicode}`);
        }
        offset += text.length;
      }
    } finally { await fs.destroy(); }
  });
}
