import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftohtmlCommand, runPdftohtmlCli, runPdftohtmlCliSync } from "./index.js";

const input = new Uint8Array(readFileSync(new URL("./fixtures/html-remote-links.pdf", import.meta.url)));
// Poppler 24.02 Linux: UF > F > Unix; named destinations remain unchanged.
// Preserve special characters as escaped markup, including quotes in file names.
const cases = readFileSync(new URL("./fixtures/html-remote-links.tsv", import.meta.url), "utf8").trimEnd().split("\n").map(row => row.split("\t"));
const escape = (text: string) => text.replaceAll("&", "&amp;").replaceAll('"', "&quot;");
for (const route of ["retained", "sync"] as const) for (const mode of ["flowing", "positioned", "xml"] as const) {
  test(`remote PDF links preserve navigation and geometry (${route}, ${mode})`, async () => {
    const outputs: string[] = [];
    for (const convert of [false, true]) {
      const path = mode === "xml" ? "/out.xml" : "/out.html";
      const args = ["-i", "-zoom", "1", "-noframes", ...(mode === "xml" ? ["-xml"] : mode === "positioned" ? ["-s"] : []), ...(convert ? ["-p"] : []), "/links.pdf", "/out"];
      let output: string;
      if (route === "retained") {
        const fs = createMemoryFuseFileSystem();
        await writeFuseFile(fs, "/links.pdf", input);
        const carrier = createCommandArguments(args);
        const result = await createPdftohtmlCommand().execute({ command: "pdftohtml", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
          stdin: (async function* () {})(), signal: new AbortController().signal,
          stdout: { async write() {} }, stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } } });
        assert.equal(result.exitCode, 0);
        assert.deepEqual(await readFuseFile(fs, "/links.pdf"), input);
        assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
        assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["links.pdf", path.slice(1), "scratch"]);
        output = new TextDecoder().decode(await readFuseFile(fs, path));
      } else {
        const files = new Map([["/links.pdf", input.slice()]]);
        const result = runPdftohtmlCliSync(args, files);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        assert.deepEqual(files.get("/links.pdf"), input);
        assert.deepEqual([...files.keys()].sort(), ["/links.pdf", path]);
        output = new TextDecoder().decode(files.get(path));
      }
      for (const [label, original, converted] of cases) {
        assert.ok(output.includes(label!), label);
        const href = convert ? converted! : original!;
        if (href) assert.ok(output.includes(`<a href="${escape(href)}">${label}</a>`), `${label}: ${output}`);
        else assert.ok(!output.includes(`">${label}</a>`), label);
      }
      outputs.push(output.replaceAll(/<a href="[^"]*">|<\/a>/g, ""));
    }
    assert.equal(outputs[0], outputs[1], "Conversion must only change link targets");
  });
}

test("async CLI exports converted remote links", async () => {
  const files = new Map([["/links.pdf", input]]);
  const result = await runPdftohtmlCli(["-xml", "-i", "-p", "/links.pdf", "/out"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(new TextDecoder().decode(files.get("/out.xml")).includes('<a href="chapter.html#2">LOWER</a>'));
});
