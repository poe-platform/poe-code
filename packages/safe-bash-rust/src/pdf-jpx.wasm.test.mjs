import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { RustWasmBash } from "./index.js";

test("JPX failures preserve all outputs, including supported earlier pages", async () => {
  const bash = new RustWasmBash({ cwd: "/", forceNative: true });
  try {
    await writeFuseFile(bash.fs, "/jpx.pdf", readFileSync(new URL("../../pdf-ast/src/fixtures/pdfjs-jp2-resetprob.pdf", import.meta.url)));
    await writeFuseFile(bash.fs, "/rgb.pdf", readFileSync(new URL("../tests/fixtures/indexed/rgb-control.pdf", import.meta.url)));
    const merged = await bash.exec("qpdf --empty --pages /rgb.pdf 1 /jpx.pdf 1 -- /later.pdf");
    assert.equal(merged.exitCode, 0, merged.stderr);
    for (const input of ["/jpx.pdf", "/later.pdf"]) {
      for (const command of ["pdftoppm -png -scale-to 400", "pdftocairo -png -scale-to 400", "pdftoppm -png -scale-to 400 -singlefile", "pdftocairo -png -scale-to 400 -singlefile", "pdfimages -list", "pdfimages -png -print-filenames", "pdfimages -all -print-filenames"]) {
        if (input === "/later.pdf" && command.endsWith("-singlefile")) continue;
        const paths = ["/out.png", "/out-1.png", "/out-2.png", "/out-000.png", "/out-001.png"];
        for (const path of paths) await writeFuseFile(bash.fs, path, Buffer.from("existing"));
        const result = await bash.exec(`${command} ${input}${command.endsWith("-list") ? "" : " /out"}`);
        assert.notEqual(result.exitCode, 0, `${command} ${input}`);
        assert.match(result.stderr, /unsupported/);
        assert.equal(result.stdout, "");
        for (const path of paths) assert.equal(Buffer.from(await readFuseFile(bash.fs, path)).toString(), "existing", `${command} ${input}: ${path}`);
      }
    }
    for (const command of ["pdftoppm", "pdftocairo", "pdfimages"]) {
      const result = await bash.exec(`${command} -png -f 1 -l 1 /later.pdf /good`);
      assert.equal(result.exitCode, 0, result.stderr);
    }
  } finally { await bash.dispose(); }
});

for (const fixture of ["pdfjs-cmykjpeg.pdf", "pdfjs-jbig2-symbol-offset.pdf"]) {
  test(`supported image control: ${fixture}`, async () => {
    const bash = new RustWasmBash({ cwd: "/", forceNative: true });
    try {
      await writeFuseFile(bash.fs, "/in.pdf", readFileSync(new URL(`../../pdf-ast/src/fixtures/${fixture}`, import.meta.url)));
      for (const [command, output] of [
        ["pdftoppm -png -scale-to 400 -singlefile /in.pdf /page", "/page.png"],
        ["pdftocairo -png -scale-to 400 -singlefile /in.pdf /page", "/page.png"],
        ["pdfimages -list /in.pdf", null],
        ["pdfimages -png /in.pdf /image", "/image-000.png"],
      ]) {
        const result = await bash.exec(command);
        assert.equal(result.exitCode, 0, result.stderr);
        if (output) assert.deepEqual((await readFuseFile(bash.fs, output)).slice(0, 8), Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10));
        else assert.ok(result.stdout.trim().split("\n").length > 2, result.stdout);
      }
    } finally { await bash.dispose(); }
  });
}
