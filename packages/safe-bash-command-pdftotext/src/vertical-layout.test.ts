import { readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftotextCommand, runPdftotextCli } from "./index.js";

const original = readFileSync(new URL("../../pdf-ast/src/fixtures/pdfjs-vertical.pdf", import.meta.url));
assert.equal(createHash("sha256").update(original).digest("hex"), "514511143db12309893fb69cdf98c76f2361c20da394f79fdff2c119ed7a4393");
const document = PdfDocument.load(original), page = document.getPage(0);
const content = new TextDecoder().decode(page.getRawContentStream());
assert.ok(content.includes("[<034b034d034f03510353>]TJ"));
assert.ok(content.includes("[<0cd40e8a07a0>]TJ"));
page.setRawContentStream(content.replace("[<034b034d034f03510353>]TJ", "SWAP").replace("[<0cd40e8a07a0>]TJ", "[<034b034d034f03510353>]TJ").replace("SWAP", "[<0cd40e8a07a0>]TJ"));

for (const [name, input, columns] of [
  ["original", original, ["あいうえお", "日本語"]],
  ["swapped", document.save(), ["日本語", "あいうえお"]],
] as const) {
  for (const flags of [[], ["-layout"]]) {
    test(`vertical Japanese columns keep reading order (${name}, ${flags.join(" ") || "default"})`, async () => {
      const args = [...flags, "/input.pdf", "-"];
      const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/input.pdf", input);
      const argumentValues = createCommandArguments(args), stdout: Uint8Array[] = [];
      const retained = await createPdftotextCommand().execute({
        command: "pdftotext", args: argumentValues.args, argumentValues, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
        stdin: (async function* () {})(), signal: new AbortController().signal,
        stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
        stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } },
      });
      assert.equal(retained.exitCode, 0);
      const buffered = await runPdftotextCli(args, new Map([["/input.pdf", input]]));
      assert.equal(buffered.exitCode, 0, buffered.stderr);
      for (const output of [Buffer.concat(stdout).toString(), buffered.output]) {
        if (flags.length) assert.equal(output, columns.join("\n") + "\n\f\f\f");
        else assert.deepEqual(output.split("\n").filter(Boolean), [...columns, "\f\f\f"]);
      }
      assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
    });
  }
}
