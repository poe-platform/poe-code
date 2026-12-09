import { Volume } from "memfs";
import { expect, it, onTestFinished } from "vitest";
import { Shell } from "@poe-platform/safe-bash";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { docxCommands } from "@poe-platform/safe-bash/commands/docx";
import * as api from "../../src/sdk.js";
import { textContext, textFixture, w } from "../../../safe-bash-docx-engine/tests/fixtures/text.js";

for (const strict of [false, true]) for (const kind of ["docx", "dotx"] as const)
for (const sample of [
  { xml: '<w:documentProtection w:enforcement="1" w:edit="readOnly" w:hash="secret-hash"/>', line: "documentProtection: enforced true; edit readOnly" },
  { xml: '<w:writeProtection w:recommended="0" w:password="secret-password"/>', line: "writeProtection: enforced true; edit unspecified" },
  { xml: '<w:documentProtection w:enforcement="invalid"/>', line: "documentProtection: enforced unknown; edit unspecified" }
]) it(`human protection state uses readable labels; strict=${strict}; kind=${kind}; line=${sample.line}`, async () => {
  const input = await textFixture("<w:p/>", { settings: { kind: "settings", xml: `<w:settings xmlns:w="${w}">${sample.xml}</w:settings>` } }, strict, { kind });
  const memory = Volume.fromJSON({ "/input": Buffer.from(input) }), fs = createMemoryFuseFileSystem(); onTestFinished(() => fs.destroy()); await writeFuseFile(fs, "/input", input);
  const shell = new Shell({ fs }).use(docxCommands({ engine: api.createDocxInspectionCommandEngine({ limits: textContext.limits }) }));
  try { const result = await shell.exec("docx settings list /input"); expect(result.exitCode, result.stderr).toBe(0); expect(result.stdout).toContain(sample.line); expect(result.stdout).not.toContain("protection["); expect(result.stdout).not.toContain("secret-"); expect(await readFuseFile(fs, "/input")).toEqual(input); } finally { await shell.dispose(); }
  expect(new Uint8Array(memory.readFileSync("/input") as Buffer)).toEqual(input);
});
