import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftotextCommand, extractPdfToTextBytes, runPdftotextCli } from "./index.js";

const input = new Uint8Array(readFileSync(new URL("./fixtures/integer-crop.pdf", import.meta.url)));
const range = ["-f", "2", "-l", "2"];

async function extract(flags: string[], exitCode: number, expected: string) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.pdf", input);
    await writeFuseFile(fs, "/out.txt", new TextEncoder().encode("KEEP"));
    const entries = await readFuseDirectory(fs, "/");
    const args = createCommandArguments([...range, ...flags, "/input.pdf", "/out.txt"]);
    let stdout = "", stderr = "";
    const result = await createPdftotextCommand().execute({
      command: "pdftotext", args: args.args, argumentValues: args, cwd: "/", env: { TMPDIR: "/" }, fs,
      stdin: (async function* () {})(), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, exitCode, stderr);
    assert.equal(stdout, "");
    assert.equal(stderr.length > 0, exitCode !== 0);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out.txt")), expected);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), input);
    assert.deepEqual(await readFuseDirectory(fs, "/"), entries);
  } finally {
    await fs.destroy();
  }
}

for (const flag of ["-x", "-y", "-W", "-H"]) {
  for (const token of ["1.5", "1.0", "1oops", "1e2", "0x10", "NaN", "Infinity", "-Infinity", "", "+", "-", " 1", "1 "]) {
    test(`rejects ${flag} ${JSON.stringify(token)} before changing files`, async () => {
      await extract(["-W", "100", "-H", "50", flag, token], 99, "KEEP");
    });
  }
}

// Recorded Poppler output for the second page's upper label.
for (const origin of ["0", "1", "+1", "-1"]) {
  test(`preserves integer crop geometry with origin ${origin}`, async () => {
    await extract(["-x", origin, "-y", origin, "-W", "+100", "-H", "50"], 0, "TOP_TWO\n\n\f");
  });
}
for (const size of ["0", "-1"]) {
  test(`preserves unbounded integer crop dimensions ${size}`, async () => {
    await extract(["-x", "0", "-y", "0", "-W", size, "-H", size], 0, "TOP_TWO\n\nLOW_TWO\n\n\f");
  });
}
test("preserves fractional resolution", async () => {
  await extract(["-r", "72.5", "-W", "100", "-H", "50"], 0, "TOP_TWO\n\n\f");
});

test("byte and map CLI entrypoints share strict crop parsing", async () => {
  const flags = [...range, "-x", "1.0", "/input.pdf", "-"];
  assert.equal(extractPdfToTextBytes(input, flags).exitCode, 99);
  assert.equal((await runPdftotextCli(flags, new Map([["/input.pdf", input]]))).exitCode, 99);
});
