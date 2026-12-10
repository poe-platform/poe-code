import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { decodePng } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createPdftohtmlCommand, runPdftohtmlCli, runPdftohtmlCliSync } from "./index.js";

const input = readFileSync(
  new URL("../../pdf-ast/src/fixtures/pdfjs-issue6931_reduced.pdf", import.meta.url)
);
for (const route of ["retained", "async", "sync"])
  test(`${route} paints TR colors in the HTML background`, async () => {
    const files = new Map<string, Uint8Array>([["input.pdf", input]]);
    const argv = ["-s", "-noframes", "input.pdf", "page.html"];
    if (route === "retained") {
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/input.pdf", input);
      const argumentValues = createCommandArguments(argv);
      const result = await createPdftohtmlCommand().execute({
        command: "pdftohtml",
        args: argumentValues.args,
        argumentValues,
        cwd: "/",
        env: {},
        fs:fs,
        signal: new AbortController().signal,
        stdin: (async function* () {})(),
        stdout: { async write() {} },
        stderr: { async write() {} }
      });
      assert.equal(result.exitCode, 0);
      for (const entry of await readFuseDirectory(fs, "/")) {
        const name = new TextDecoder().decode(entry.name);
        if (name.endsWith(".png") || name.endsWith(".html"))
          files.set(name, await readFuseFile(fs, "/" + name));
      }
    } else
      assert.equal(
        (await (route === "async" ? runPdftohtmlCli : runPdftohtmlCliSync)(argv, files)).exitCode,
        0
      );
    const png = [...files].find(([name]) => name.endsWith(".png"));
    assert.ok(png);
    const image = decodePng(png![1]);
    const x = Math.floor((image.width * 800) / 928),
      y = Math.floor((image.height * 500) / 1200),
      offset = (y * image.width + x) * 4;
    assert.deepEqual([...image.data.slice(offset, offset + 3)], [253, 253, 253]);
    const html = new TextDecoder().decode(files.get("page.html"));
    assert.ok(html.includes(png![0]));
    assert.ok(html.includes("The color should be red"));
  });
