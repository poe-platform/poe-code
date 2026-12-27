import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftotextCommand, runPdftotextCli } from "./index.js";

const input = new Uint8Array(readFileSync(new URL("./fixtures/integer-crop.pdf", import.meta.url)));
// Recorded Poppler text for the second page; resolution and column spacing
// preserve these two vertically separated labels.
const text = "TOP_TWO\n\nLOW_TWO\n\n\f";

for (const option of ["-r", "-colspacing"]) {
  const valid = ["10", "10.0", "1e1", "1.0e+1", "1E1", "1e+01", "100e-1", ".1e2", "1.e1", "+1e1"];
  const invalid = ["1e", "10junk", "1e+", "1e1junk", "1e309", "1e-9999", "0", "-1", "0e1", "-1e1", "1e1\n", "10\n", " 10", "10 ", "NaN", "Infinity", "0x10"];
  if (option === "-colspacing") invalid.push("11", "1.1e1");
  for (const operand of [...valid, ...invalid]) {
    const exitCode = valid.includes(operand) ? 0 : 99;
    const expected = exitCode === 0 ? text : "";
    const flags = ["-f", "2", "-l", "2", option, operand, "/input.pdf"];

    test(`buffered ${option} ${JSON.stringify(operand)}`, async () => {
      const result = await runPdftotextCli([...flags, "-"], new Map([["/input.pdf", input]]));
      assert.equal(result.exitCode, exitCode, result.stderr);
      assert.equal(result.output, expected);
      assert.equal(result.stderr.length > 0, exitCode !== 0);
    });

    for (const destination of ["-", "/out.txt"]) {
      test(`retained ${option} ${JSON.stringify(operand)} to ${destination}`, async () => {
        const fs = createMemoryFuseFileSystem();
        try {
          await writeFuseFile(fs, "/input.pdf", input);
          await writeFuseFile(fs, "/out.txt", new TextEncoder().encode("KEEP"));
          const args = createCommandArguments([...flags, destination]);
          const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
          const result = await createPdftotextCommand().execute({
            command: "pdftotext", args: args.args, argumentValues: args, cwd: "/", env: {}, fs,
            stdin: (async function* () {})(), signal: new AbortController().signal,
            stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
            stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
          });
          assert.equal(result.exitCode, exitCode, Buffer.concat(stderr).toString());
          assert.equal(Buffer.concat(stdout).toString(), destination === "-" ? expected : "");
          assert.equal(Buffer.concat(stderr).length > 0, exitCode !== 0);
          assert.deepEqual(await readFuseFile(fs, "/out.txt"), new TextEncoder().encode(
            destination !== "-" && exitCode === 0 ? text : "KEEP",
          ));
          assert.deepEqual(await readFuseFile(fs, "/input.pdf"), input);
        } finally {
          await fs.destroy();
        }
      });
    }
  }
}
