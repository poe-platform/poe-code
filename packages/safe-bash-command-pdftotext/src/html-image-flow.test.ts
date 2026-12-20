import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftohtmlCommand, runPdftohtmlCliSync } from "./index.js";

const input = new Uint8Array(readFileSync(new URL("./fixtures/html-natural-image-size.pdf", import.meta.url)));
// Poppler 24.02: <img src="out-1_1.jpg"/><br/>\nPicture label<br/>.
// The 16x16 image occupies a 48x48 point rectangle; flow is independent of sizing.
for (const route of ["retained", "sync"]) for (const mode of ["flowing", "dataurls", "ignore", "xml", "positioned"]) {
  test(`HTML image line separation (${route}, ${mode})`, async () => {
    const args = ["-noframes", "-zoom", "1", ...(mode === "ignore" ? ["-i"] : mode === "dataurls" ? ["-dataurls"] : mode === "xml" ? ["-xml"] : mode === "positioned" ? ["-s"] : []), "/input.pdf", "/out"];
    const output = mode === "xml" ? "/out.xml" : "/out.html";
    const files = new Map<string, Uint8Array>([["/input.pdf", input]]);
    if (route === "retained") {
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/input.pdf", input);
      const argumentValues = createCommandArguments(args);
      const result = await createPdftohtmlCommand().execute({
        command: "pdftohtml", args: argumentValues.args, argumentValues, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
        stdin: (async function* () {})(), signal: new AbortController().signal,
        stdout: { async write() {} }, stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } }
      });
      assert.equal(result.exitCode, 0);
      for (const entry of await readFuseDirectory(fs, "/")) {
        const name = "/" + new TextDecoder().decode(entry.name);
        if (name !== "/scratch") files.set(name, await readFuseFile(fs, name));
      }
      assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
    } else {
      const result = runPdftohtmlCliSync(args, files);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
    }
    assert.deepEqual(files.get("/input.pdf"), input);
    const html = new TextDecoder().decode(files.get(output));
    assert.ok(html.includes("Picture label"), html);
    if (mode === "ignore") {
      assert.ok(!html.includes("<img"), html);
      assert.equal(html.split("<br/>").length - 1, 1, html);
    } else {
      const image = html.slice(html.indexOf(mode === "xml" ? "<image " : "<img "));
      const afterImage = image.slice(image.indexOf("/>") + 2);
      assert.equal(afterImage.startsWith("<br/>"), mode === "flowing" || mode === "dataurls", html);
      assert.ok(afterImage.includes("Picture label"), html);
      if (mode === "flowing" || mode === "dataurls") assert.ok(afterImage.startsWith("<br/>\nPicture label<br/>"), html);
      if (mode !== "dataurls") assert.ok(html.includes(`src="${mode === "positioned" ? "out001.png" : "out-1_1.png"}"`), html);
    }
    assert.deepEqual([...files.keys()].sort(), ["/input.pdf", output, ...(mode === "ignore" || mode === "dataurls" ? [] : [mode === "positioned" ? "/out001.png" : "/out-1_1.png"])].sort());
  });
}
