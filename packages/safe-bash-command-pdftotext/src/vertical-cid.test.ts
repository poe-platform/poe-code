import { readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftotextCommand, createPdftohtmlCommand, runPdftotextCli, runPdftohtmlCli } from "./index.js";

const input = readFileSync(new URL("../../pdf-ast/src/fixtures/vertical-cid.pdf", import.meta.url));
for (const flags of [[], ["-layout"], ["-raw"], ["-xml", "-hidden", "-i", "-stdout"]]) {
  test(`vertical CID columns survive retained and in-memory extraction: ${flags.join(" ")}`, async () => {
    const html = flags.includes("-xml"), args = [...flags, "/vertical.pdf", ...(html ? [] : ["-"])];
    const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/vertical.pdf", input);
    const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [], argumentValues = createCommandArguments(args);
    const result = await (html ? createPdftohtmlCommand() : createPdftotextCommand()).execute({
      command: html ? "pdftohtml" : "pdftotext", args: argumentValues.args, argumentValues, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
      stdin: (async function* () {})(), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout.push(bytes.slice()); } }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
    });
    assert.equal(result.exitCode, 0); assert.equal(Buffer.concat(stderr).toString(), "");
    const helper = await (html ? runPdftohtmlCli : runPdftotextCli)(args, new Map([["/vertical.pdf", input]]));
    assert.equal(helper.exitCode, 0, helper.stderr);
    for (const output of [Buffer.concat(stdout).toString(), ("stdout" in helper ? helper.stdout : helper.output)]) {
      assert.equal(output.split("あ〜ー―あ").length - 1, 4, output);
      for (const caption of ["DW 1500", "DW 500", "stroke", "fill stroke"]) assert.ok(output.includes(caption), output);
      if (html) {
        assert.equal(output.split("<text ").length - 1, 8, output);
        assert.ok(!output.includes('width="563"'), output);
      }
    }
    assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
  });
}
