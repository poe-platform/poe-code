import { readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftotextCommand, createPdftohtmlCommand, runPdftotextCli, runPdftohtmlCli } from "./index.js";

for (const [html, flags] of [
  [false, []], [false, ["-raw"]], [false, ["-layout"]], [false, ["-bbox-layout"]],
  [true, ["-stdout"]], [true, ["-xml", "-stdout"]],
] as const) {
  test(`expands embedded Type1C ligatures in buffered and retained extraction: html=${html} ${flags.join(" ")}`, async () => {
    const bytes = await readFile(new URL("./fixtures/type1c-ligature.pdf", import.meta.url));
    const original = bytes.slice();
    const args = [...flags, "/input.pdf", ...(html ? [] : ["-"])];
    const helper = await (html ? runPdftohtmlCli : runPdftotextCli)(args, new Map([["/input.pdf", bytes]]));
    assert.equal(helper.exitCode, 0, helper.stderr);
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.pdf", bytes);
    const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
    const argumentValues = createCommandArguments(args);
    const result = await (html ? createPdftohtmlCommand() : createPdftotextCommand()).execute({
      command: html ? "pdftohtml" : "pdftotext", args: argumentValues.args, argumentValues,
      cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
      stdin: (async function* () {})(), signal: new AbortController().signal,
      stdout: { async write(chunk) { stdout.push(chunk.slice()); } },
      stderr: { async write(chunk) { stderr.push(chunk.slice()); } },
    });
    assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
    for (const output of [Buffer.concat(stdout).toString(), "stdout" in helper ? helper.stdout : helper.output]) {
      assert.ok(output.includes("notification"), output);
      assert.ok(!output.includes("ﬁ"), output);
    }
    assert.deepEqual(bytes, original);
    assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
  });
}
