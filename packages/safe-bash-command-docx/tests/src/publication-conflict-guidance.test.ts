import { expect, it } from "vitest";
import { MemoryFileSystem } from "@poe-code/safe-fs/core";
import { createDocxInspectionCommandEngine } from "../../src/inspection-command.js";
import { commandDiagnostic } from "../../src/command.js";
import { paragraph, textContext, textFixture } from "../../../safe-bash-docx-engine/tests/fixtures/text.js";

it.each([false, true])("explains publication conflict recovery without changing files (input alias: %s)", async alias => {
  const bytes = await textFixture(paragraph("Draft café 🌊"));
  const volume = new MemoryFileSystem();
  await volume.writeFile("/input.docx", bytes);
  await volume.writeFile("/existing.docx", new TextEncoder().encode("Keep destination"));
  let stdout = "", stderr = "";
  const result = await createDocxInspectionCommandEngine({ limits: textContext.limits }).execute({
    args: ["text", "replace", "/input.docx", "--find", "Draft", "--with", "Final", "--all", "--dry-run", "-o", alias ? "/input.docx" : "/existing.docx", ...(alias ? ["--force"] : []), "--json"].map(word => new TextEncoder().encode(word)),
    cwd: "/", signal: new AbortController().signal,
    filesystem: { ...volume.fuse!, async publish() { throw new Error("Unexpected publication"); } },
    stdin: { [Symbol.asyncIterator]() { throw new Error("Unexpected stdin acquisition"); } },
    stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
  });
  expect(result.exitCode).toBe(1);
  const envelope = JSON.parse(stdout);
  expect(envelope).toMatchObject({ ok: false, data: null, affected: 0, locations: [], errors: [{ code: "conflict" }] });
  expect(await volume.readFile("/input.docx")).toEqual(bytes);
  expect(new TextDecoder().decode(await volume.readFile("/existing.docx"))).toBe("Keep destination");
  expect(envelope.errors[0].message).toContain("Choose a new output path");
  expect(envelope.errors[0].message).toContain("--in-place only for intentional input replacement");
  expect(stderr).toContain(envelope.errors[0].message);
  expect(stderr).not.toContain("Draft café");
  expect(stderr).not.toContain("--force");
  expect(new TextEncoder().encode(commandDiagnostic("Document operation failed: conflict", "conflict", 48).human).length).toBeLessThanOrEqual(48);
});
