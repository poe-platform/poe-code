import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

const document = PdfDocument.create();
document.addPage().drawText("Stream options", { x: 20, y: 20 });
const input = document.save();

// qpdf's --stream-data contract accepts only compress, preserve, and uncompress:
// https://qpdf.readthedocs.io/en/11.9/cli.html#option-stream-data
for (const [value, flags] of [
  ["invalid", ["in.pdf", "out.pdf", "--stream-data=invalid"]],
  ["", ["in.pdf", "out.pdf", "--stream-data="]],
  ["Compress", ["in.pdf", "out.pdf", "--stream-data=Compress"]],
  ["invalid", ["in.pdf", "existing.pdf", "--stream-data=preserve", "--stream-data=invalid"]],
  ["invalid", ["in.pdf", "--replace-input", "--stream-data=invalid", "--stream-data=compress"]],
  ["invalid", ["in.pdf", "-", "--stream-data=invalid"]],
] as const) {
  it(`rejects ${flags.join(" ")} without modifying files or producing PDF output`, async () => {
    const files = new Map([["in.pdf", input.slice()], ["existing.pdf", new TextEncoder().encode("KEEP")]]);
    const before = structuredClone(files);
    const result = await runQpdfCli(flags, files);
    assert.deepEqual(result, { exitCode: 2, stdout: "", stderr: `qpdf: invalid stream-data mode ${value}\n` });
    assert.deepEqual(files, before);
  });
}

it("rejects invalid stream data through the synchronous API", () => {
  const files = new Map([["in.pdf", input.slice()]]), before = structuredClone(files);
  assert.deepEqual(runQpdfCliSync(["in.pdf", "out.pdf", "--stream-data=invalid"], files), {
    exitCode: 2, stdout: "", stderr: "qpdf: invalid stream-data mode invalid\n",
  });
  assert.deepEqual(files, before);
});

it("rejects invalid stream data through the shell command before reading stdin or writing files", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/out.pdf", input);
    const before = await readFuseDirectory(fs, "/");
    const carrier = createCommandArguments(["-", "out.pdf", "--stream-data=invalid"]);
    const stderr: Uint8Array[] = [];
    const result = await createQpdfCommand().execute({
      command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: {}, fs,
      signal: new AbortController().signal,
      stdin: (async function* () { assert.fail("must not read stdin"); yield input; })(),
      stdout: { async write() { assert.fail("must not write stdout"); } },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
    });
    assert.equal(result.exitCode, 2);
    assert.equal(Buffer.concat(stderr).toString(), "qpdf: invalid stream-data mode invalid\n");
    assert.deepEqual(await readFuseDirectory(fs, "/"), before);
    assert.deepEqual(await readFuseFile(fs, "/out.pdf"), input);
  } finally { await fs.destroy(); }
});
