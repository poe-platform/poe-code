import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftotextCommand, extractPdfToTextBytes, runPdftotextCli } from "./index.js";

const input = new Uint8Array(readFileSync(new URL("./fixtures/last-page.pdf", import.meta.url)));
// Recorded Poppler 24.02.0 stdout for this three-page Helvetica fixture.
const first = "PAGE ONE ALPHA\n\nONE LOWER\n\n\f";
const second = "PAGE TWO BETA\n\nTWO LOWER\n\n\f";
const third = "PAGE THREE GAMMA\n\nTHREE LOWER\n\n\f";
const cases: [string[], number, string][] = [
  [["-f", "2", "-l", "-5"], 0, second + third],
  [["-f", "2", "-l", "-1"], 0, second + third],
  [["-f", "2", "-l", "-10"], 0, second + third],
  [["-f", "2"], 0, second + third],
  [["-f", "1", "-l", "0"], 0, first + second + third],
  [[], 0, first + second + third],
  [["-f", "2", "-l", "2"], 0, second],
  [["-x", "abc"], 99, ""],
  [["-W", "NaN"], 99, ""],
];

for (const [flags, exitCode, expected] of cases) {
  test(`byte extraction matches Poppler page range: ${flags.join(" ")}`, () => {
    const result = extractPdfToTextBytes(input, flags);
    assert.equal(result.exitCode, exitCode, result.stderr);
    assert.equal(result.output, expected);
    assert.equal(result.stderr.length > 0, exitCode !== 0);
  });
  test(`retained command matches Poppler page range: ${flags.join(" ")}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.pdf", input);
      const args = createCommandArguments([...flags, "/input.pdf", "-"]);
      const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
      const result = await createPdftotextCommand().execute({
        command: "pdftotext", args: args.args, argumentValues: args, cwd: "/", env: {}, fs,
        stdin: (async function* () {})(), signal: new AbortController().signal,
        stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
        stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
      });
      assert.equal(result.exitCode, exitCode, Buffer.concat(stderr).toString());
      assert.deepEqual(Buffer.concat(stdout), Buffer.from(expected));
      assert.equal(Buffer.concat(stderr).length > 0, exitCode !== 0);
    } finally {
      await fs.destroy();
    }
  });
}

test("map CLI accepts negative last-page values", async () => {
  const result = await runPdftotextCli(["-f", "2", "-l", "-5", "input.pdf", "-"], new Map([["input.pdf", input]]));
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.output, second + third);
});
