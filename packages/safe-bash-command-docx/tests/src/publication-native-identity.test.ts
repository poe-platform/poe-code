import { createMemoryFuseFileSystem, linkFusePath, readFuseFile, toByteSource, writeFuseFile, type FuseFileSystem, type FuseStat } from "@poe-code/safe-fs/core";
import { registerFuseIdentity, resolveFuseIdentity } from "@poe-code/safe-fs/runtime-core";
import { expect, it, onTestFinished } from "vitest";
import { createDocxCommand } from "../../src/index.js";
import { createDocxInspectionCommandEngine, extractDocumentText } from "../../src/sdk.js";
import { paragraph, textContext, textFixture } from "../engine-fixtures/fixtures/text.js";

it("publishes identical replacements through the public command with native identity alone", async () => {
  const original = await textFixture(paragraph("END-1018"));
  let expected: Uint8Array | undefined;
  for (const display of [true, false]) {
    const { fs, memory } = await fixture(original, display, true);
    for (const output of ["existing.docx", "fresh.docx"]) {
      const result = await replace(fs, output);
      expect(result.exitCode, result.stderr).toBe(0);
      expect(result.envelope).toMatchObject({ ok: true, affected: 1, errors: [] });
      const bytes = await readFuseFile(memory, "/" + output);
      expect((await extractDocumentText(bytes, textContext)).text).toContain("CANON-1110");
      expected ??= bytes;
      expect(bytes).toEqual(expected);
      expect(await readFuseFile(memory, "/input.docx")).toEqual(original);
    }
  }
});

it.each([
  { output: "input.docx", display: false, proof: true, code: "conflict", exitCode: 1 },
  { output: "alias.docx", display: false, proof: true, code: "conflict", exitCode: 1 },
  { output: "existing.docx", display: false, proof: false, code: "unsupported-publication", exitCode: 3 },
  { output: "existing.docx", display: true, proof: false, code: "unsupported-publication", exitCode: 3 }
])("preserves $output on $code with display=$display and proof=$proof", async ({ output, display, proof, code, exitCode }) => {
  const original = await textFixture(paragraph("END-1018"));
  const { fs, memory } = await fixture(original, display, proof);
  const before = await readFuseFile(memory, "/" + output);
  const result = await replace(fs, output);
  expect(result.exitCode, result.stderr).toBe(exitCode);
  expect(result.envelope).toMatchObject({ ok: false, affected: 0, errors: [{ code }] });
  expect(await readFuseFile(memory, "/" + output)).toEqual(before);
  expect(await readFuseFile(memory, "/input.docx")).toEqual(original);
});

async function fixture(original: Uint8Array, display: boolean, proof: boolean) {
  const memory = createMemoryFuseFileSystem();
  onTestFinished(() => memory.destroy());
  await writeFuseFile(memory, "/input.docx", original);
  await writeFuseFile(memory, "/existing.docx", new TextEncoder().encode("Keep destination"));
  await linkFusePath(memory, "/input.docx", "/alias.docx");
  const metadata = (attr: FuseStat) => {
    const copy = { ...attr };
    if (!display) { delete copy.identityDomain; delete copy.dev; delete copy.ino; }
    return copy;
  };
  const fs: FuseFileSystem = {
    ...memory,
    async lookup(...args) { const entry = await memory.lookup(...args); return { ...entry, attr: metadata(entry.attr) }; },
    async getattr(...args) { return metadata(await memory.getattr(...args)); }
  };
  delete fs.sameInode;
  if (proof) registerFuseIdentity(fs, (ino, options) => resolveFuseIdentity(memory, ino, options));
  return { fs, memory };
}

async function replace(fs: FuseFileSystem, output: string) {
  let stdout = "", stderr = "";
  const result = await createDocxCommand({ engine: createDocxInspectionCommandEngine({ limits: textContext.limits }), limits: { maxArgumentBytes: 4096 } }).execute({
    command: "docx", args: ["text", "replace", "input.docx", "--find", "END-1018", "--with", "CANON-1110", "--all", "--output", output, "--force", "--json"],
    cwd: "/", env: {}, fs, stdin: toByteSource(""), signal: textContext.signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  return { ...result, stderr, envelope: JSON.parse(stdout) };
}
