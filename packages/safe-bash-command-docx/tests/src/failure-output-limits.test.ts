import { afterEach, expect, it, vi } from "vitest";
import { ArchiveExtractionError, extractDocumentArchive } from "safe-bash-docx-engine/extract";
import { ResourceLimitError } from "safe-bash-docx-engine/archive";
import { type DocumentBudget } from "safe-bash-docx-engine/budget";
import { commandDiagnostic, createDocxCommandEngine } from "../../src/command.js";
import { createDocxInspectionCommandEngine } from "../../src/inspection-command.js";
import { executeXmlCommand } from "../../src/xml-command.js";
import { streamingFixture } from "../fixtures/streaming-filesystem.js";

vi.mock("../../src/xml-command.js", () => ({ executeXmlCommand: vi.fn() }));
vi.mock("safe-bash-docx-engine/extract", async importOriginal => ({ ...await importOriginal<typeof import("safe-bash-docx-engine/extract")>(), extractDocumentArchive: vi.fn() }));
afterEach(() => { vi.restoreAllMocks(); vi.mocked(executeXmlCommand).mockReset(); vi.mocked(extractDocumentArchive).mockReset(); });

function request(words: string[]) {
  const controller = new AbortController();
  const stdout = vi.fn(async (_bytes: Uint8Array) => {});
  const stderr = vi.fn(async (_bytes: Uint8Array) => {});
  const input = vi.fn(async function* () { yield new Uint8Array([1]); });
  return { controller, stdout, stderr, input, value: {
    args: words.map(word => new TextEncoder().encode(word)),
    signal: controller.signal, cwd: "/", stdin: { [Symbol.asyncIterator]: input },
    filesystem: streamingFixture(input), stdout: { write: stdout }, stderr: { write: stderr }
  } };
}
function written(sink: ReturnType<typeof request>["stdout"]): Uint8Array {
  return Buffer.concat(sink.mock.calls.map(([bytes]) => bytes));
}

it.each([1, 64, 1024])("bounds usage and discovery failures at %i serialized bytes before encoding", async serializedOutput => {
  for (const invalid of [true, false]) {
    const req = request(["schema", "--json", ...(invalid ? ["--bad"] : [])]);
    const execute = vi.fn(async () => ({ exitCode: 0 }));
    const stringify = vi.spyOn(JSON, "stringify");
    const result = await createDocxCommandEngine({ execute }, { serializedOutput, diagnosticBytes: 128 }).execute(req.value);
    expect(result.exitCode).toBe(invalid ? 2 : 4);
    expect(execute).not.toHaveBeenCalled();
    expect(req.input).not.toHaveBeenCalled();
    expect(written(req.stdout).length).toBeLessThanOrEqual(serializedOutput);
    expect(written(req.stderr).length).toBeGreaterThan(0);
    expect(written(req.stderr).length).toBeLessThanOrEqual(128);
    const failureSerializations = stringify.mock.calls.filter(([value]) => value && typeof value === "object" && "ok" in value && value.ok === false);
    if (serializedOutput < 1024) {
      expect(req.stdout).not.toHaveBeenCalled();
      expect(failureSerializations).toHaveLength(0);
    } else {
      expect(JSON.parse(new TextDecoder().decode(written(req.stdout)))).toMatchObject({ ok: false, data: null, errors: [{ code: invalid ? "usage" : "limit-exceeded" }] });
      expect(req.stdout).toHaveBeenCalledTimes(1);
    }
    stringify.mockRestore();
  }
});

it.each([1, 31, 32, 64])("counts JSON diagnostic overhead and truncation within %i bytes", async diagnosticBytes => {
  const req = request(["version", "--json", "--bad"]);
  const result = await createDocxCommandEngine({ async execute() { throw new Error("unexpected handler"); } }, { diagnosticBytes }).execute(req.value);
  expect(result.exitCode).toBe(2);
  expect(written(req.stderr).length).toBeLessThanOrEqual(diagnosticBytes);
  if (written(req.stdout).length) {
    const envelope = JSON.parse(new TextDecoder().decode(written(req.stdout)));
    expect(new TextEncoder().encode(JSON.stringify(envelope.errors)).length).toBeLessThanOrEqual(diagnosticBytes);
  } else expect(diagnosticBytes).toBeLessThanOrEqual(31);
  const diagnostic = commandDiagnostic('海"\n'.repeat(100), "usage", diagnosticBytes);
  expect(new TextEncoder().encode(diagnostic.human).length).toBeLessThanOrEqual(diagnosticBytes);
});

it.each([1, 64, 1024])("bounds injected post-acquisition failures at %i bytes", async serializedOutput => {
  const req = request(["xml", "get", "/input.docx", "--part", "/word/document.xml", "--json"]);
  vi.mocked(executeXmlCommand).mockRejectedValueOnce(new ResourceLimitError("Injected document failure"));
  const result = await createDocxInspectionCommandEngine({ documentLimits: { serializedOutput, diagnosticBytes: 128 } }).execute(req.value);
  expect(result.exitCode).toBe(4);
  expect(req.input).toHaveBeenCalledTimes(1);
  expect(executeXmlCommand).toHaveBeenCalledTimes(1);
  expect(written(req.stdout).length).toBeLessThanOrEqual(serializedOutput);
  expect(written(req.stderr).length).toBeLessThanOrEqual(128);
  if (serializedOutput === 1024) expect(JSON.parse(new TextDecoder().decode(written(req.stdout)))).toMatchObject({ ok: false, errors: [{ code: "limit-exceeded" }] });
  else expect(req.stdout).not.toHaveBeenCalled();
});

it.each(["work", "retainedBytes"] as const)("does not reset exhausted %s when reporting a source failure", async name => {
  const req = request(["create", "--content-file", "content.json", "--output", "out.docx", "--json"]);
  let acquired: DocumentBudget | undefined;
  const execute = vi.fn(async () => ({ exitCode: 0 }));
  const engine = createDocxCommandEngine({ execute, async readSource(_source, _request, budget) {
    acquired = budget;
    budget.charge(name, budget.limits[name] - budget.usage[name]);
    throw new ResourceLimitError("Exhausted source budget");
  } }, { [name]: 100000 });
  expect((await engine.execute(req.value)).exitCode).toBe(4);
  expect(acquired?.usage[name]).toBe(100000);
  expect(execute).not.toHaveBeenCalled();
  expect(req.stdout).not.toHaveBeenCalled();
  expect(req.stderr).toHaveBeenCalledTimes(1);
});

it("does not publish a failure envelope after diagnostic cancellation", async () => {
  const req = request(["xml", "get", "/input.docx", "--part", "/word/document.xml", "--json"]);
  vi.mocked(executeXmlCommand).mockRejectedValueOnce(new Error("Injected document failure"));
  req.stderr.mockImplementation(async () => { req.controller.abort(); });
  expect((await createDocxInspectionCommandEngine().execute(req.value)).exitCode).toBe(130);
  expect(req.stdout).not.toHaveBeenCalled();
});

it.each([1, 64, 1024])("keeps version discovery bounded at %i bytes", async serializedOutput => {
  const req = request(["version", "--json"]);
  const execute = vi.fn(async () => ({ exitCode: 0 }));
  const result = await createDocxCommandEngine({ execute }, { serializedOutput, diagnosticBytes: 1 }).execute(req.value);
  expect(result.exitCode).toBe(serializedOutput === 1024 ? 0 : 4);
  expect(written(req.stdout).length).toBeLessThanOrEqual(serializedOutput);
  expect(written(req.stderr).length).toBeLessThanOrEqual(1);
  expect(execute).not.toHaveBeenCalled();
  expect(req.input).not.toHaveBeenCalled();
  if (serializedOutput === 1024) expect(JSON.parse(new TextDecoder().decode(written(req.stdout)))).toMatchObject({ operation: "version", ok: true });
  else expect(req.stdout).not.toHaveBeenCalled();
});

it("keeps lowered CLI limits on parse failures", async () => {
  const req = request(["inspect", "/input.docx", "--json", "--limit", "serializedOutput=64", "--limit", "diagnosticBytes=1", "--bad"]);
  const execute = vi.fn(async () => ({ exitCode: 0 }));
  expect((await createDocxCommandEngine({ execute }).execute(req.value)).exitCode).toBe(2);
  expect(req.stdout).not.toHaveBeenCalled();
  expect(written(req.stderr).length).toBe(1);
  expect(execute).not.toHaveBeenCalled();
});

it("retains generic failure mapping without exposing injected details", async () => {
  const req = request(["xml", "get", "/input.docx", "--part", "/word/document.xml", "--json"]);
  vi.mocked(executeXmlCommand).mockRejectedValueOnce(new Error("Private injected failure"));
  expect((await createDocxInspectionCommandEngine().execute(req.value)).exitCode).toBe(1);
  const envelope = JSON.parse(new TextDecoder().decode(written(req.stdout)));
  expect(envelope).toMatchObject({ ok: false, data: null, errors: [{ code: "invalid-package", message: "Document operation failed: invalid-package" }] });
  expect(req.input).toHaveBeenCalledTimes(1);
});

it.each([1, 64, 1024])("bounds extraction failure receipts at %i bytes", async serializedOutput => {
  const req = request(["extract", "/input.docx", "--output-dir", "/out", "--allow-partial-output", "--json"]);
  const data = { outputDir: "/out", complete: false, possiblePartialOutput: false, entries: [], manifestPublished: false };
  vi.mocked(extractDocumentArchive).mockRejectedValueOnce(new ArchiveExtractionError(new ResourceLimitError("Injected extraction limit"), data));
  const result = await createDocxInspectionCommandEngine({ documentLimits: { serializedOutput, diagnosticBytes: 128 } }).execute(req.value);
  expect(result).toMatchObject({ exitCode: 4, extraction: data });
  expect(written(req.stdout).length).toBeLessThanOrEqual(serializedOutput);
  expect(written(req.stderr).length).toBeLessThanOrEqual(128);
  if (serializedOutput === 1024) expect(JSON.parse(new TextDecoder().decode(written(req.stdout)))).toMatchObject({ ok: false, data });
  else expect(req.stdout).not.toHaveBeenCalled();
});
