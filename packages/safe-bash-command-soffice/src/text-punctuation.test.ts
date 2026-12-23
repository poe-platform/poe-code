import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCliSync } from "./index.js";
import { starCalcCsvEncoder } from "./starcalc-csv.js";
import reference from "./fixtures/text-punctuation.json" with { type: "json" };

const input = new Uint8Array(Buffer.from(reference.inputBase64, "base64"));
assert.equal(createHash("sha256").update(input).digest("hex"), reference.inputSHA256);

// Recorded DOCX bytes and outputs cover eight punctuation substitutions, native
// é/©, and ellipsis/minus/euro/CJK controls; Unicode keeps every character intact.
for (const [charset, hex] of Object.entries(reference.outputs)) it(`matches recorded Writer punctuation bytes in ${charset}`, async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/punctuation.docx", input);
    const result = await createSofficeCommand().execute({
      command: "soffice", fs, cwd: "/", env: {}, signal: new AbortController().signal,
      ...createCommandArguments(["--convert-to", `txt:Text (encoded):${charset}`, "/punctuation.docx"]),
      stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } }
    });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/punctuation.txt"), new Uint8Array(Buffer.from(hex, "hex")));
    assert.deepEqual(await readFuseFile(fs, "/punctuation.docx"), input);
  } finally { await fs.destroy(); }
});

it("uses Writer punctuation substitutions through the synchronous SDK", () => {
  const files = new Map([["/punctuation.docx", input.slice()]]);
  const result = runSofficeCliSync(["--convert-to", "txt:Text (encoded):ISO_8859_1", "/punctuation.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/punctuation.txt"), new Uint8Array(Buffer.from(reference.outputs.ISO_8859_1, "hex")));
  assert.deepEqual(files.get("/punctuation.docx"), input);
});

for (const [charset, hex] of [["12", "e9a93f3f3f3f3f3f3f3f3f3f3f3f"], ["1", "e9a93f3f969791929394853f803f"]] as const) {
  it(`preserves spreadsheet encoding ${charset} without Writer substitutions`, () => {
    assert.deepEqual(starCalcCsvEncoder(charset).encode("é©‐‑–—‘’“”…−€漢"), new Uint8Array(Buffer.from(hex, "hex")));
  });
}

for (const failure of ["cancellation", "output limit"] as const) it(`keeps punctuation output atomic on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), previous = new TextEncoder().encode("previous text");
  try {
    await writeFuseFile(fs, "/punctuation.docx", input);
    await writeFuseFile(fs, "/punctuation.txt", previous);
    if (failure === "cancellation") controller.abort();
    await assert.rejects(async () => createSofficeCommand(failure === "output limit" ? { limits: { maxOutputBytes: 1 } } : {}).execute({
      command: "soffice", fs, cwd: "/", env: {}, signal: controller.signal,
      ...createCommandArguments(["--convert-to", "txt:Text (encoded):ISO_8859_1", "/punctuation.docx"]),
      stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} }
    }), failure === "cancellation" ? /abort/i : /limit/i);
    assert.deepEqual(await readFuseFile(fs, "/punctuation.txt"), previous);
    assert.deepEqual(await readFuseFile(fs, "/punctuation.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["punctuation.docx", "punctuation.txt"]);
  } finally { await fs.destroy(); }
});
