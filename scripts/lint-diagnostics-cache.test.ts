import { createFsFromVolume, Volume } from "memfs";
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createCheckCache } from "./check-cache.mjs";
import { createLintDiagnosticsCache } from "./lint-diagnostics-cache.mjs";
import { lintRoot, model, root } from "./lint-eslint.fixtures.js";

function fixture() {
  const fileSystem = createFsFromVolume(new Volume());
  const store = createCheckCache({ directory: "/cache", fileSystem });
  const subject = { filename: "/repo/src/unit.ts", bytes: Buffer.from("export const value = 1;"), configuration: { rules: { "no-debugger": [2] } } };
  const result = { filePath: subject.filename, messages: [], errorCount: 0, warningCount: 0, fatalErrorCount: 0 };
  return { store, subject, result, cache: createLintDiagnosticsCache({ root: "/repo", store, salt: "tool-versions" }) };
}

describe("lint diagnostic caching", () => {
  it.each([false, true])("rejects pre-warning-fix false-clean receipts (batch: %s)", (batchMode) => {
    const { store, subject, result } = fixture();
    const salt = "tool-versions";
    const configurationKey = createHash("sha256").update(JSON.stringify(subject.configuration)).digest("hex");
    const key = createHash("sha256").update(salt).update(configurationKey)
      .update("src/unit.ts").update(subject.bytes).digest("hex");
    store.write(key, { success: true, result });
    const indexKey = createHash("sha256").update("lint-diagnostics-index-v1\0" + salt).digest("hex");
    store.write(indexKey, { success: true, keys: [key] });
    const cache = createLintDiagnosticsCache({ root: "/repo", store, salt, batchMode });
    expect(cache.read(subject)).toBeNull();
    cache.save(subject, result);
    cache.flush();
    expect(createLintDiagnosticsCache({ root: "/repo", store, salt, batchMode }).read(subject))
      .toMatchObject(result);
  });
  it("reads current files on a warm run and rejects changed source", async () => {
    const fileSystem = createFsFromVolume(new Volume());
    const diagnosticsCache = createLintDiagnosticsCache({ root, salt: "tools", store: createCheckCache({ directory: "/cache", fileSystem }) });
    const first = model({ "src/unit.js": "export const value = 1;" });
    const cold = await lintRoot({ root, fileSystem: first.fileSystem, config: first.config,  diagnosticsCache });
    const second = model({ "src/unit.js": "export const value = 1;" });
    const warm = await lintRoot({ root, fileSystem: second.fileSystem, config: second.config,  diagnosticsCache });
    expect(warm).toMatchObject({ complete: true, exitCode: 0 });
    expect(warm.cacheHits).toBeGreaterThan(0);
    expect(cold.cacheHits).toBe(0);
    expect(second.operations).toEqual(first.operations);
    const changed = model({ "src/unit.js": "unknownBinding();" });
    expect(await lintRoot({ root, fileSystem: changed.fileSystem, config: changed.config,  diagnosticsCache })).toMatchObject({ exitCode: 1 });
  }, 20000);

  it("reuses clean diagnostics across checkout paths and invalidates source, rules and tool versions", () => {
    const { store, subject, result, cache } = fixture();
    expect(cache.read(subject)).toBeNull();
    cache.save(subject, result);
    expect(cache.read(subject)).toEqual(result);
    const other = createLintDiagnosticsCache({ root: "/other", store, salt: "tool-versions" });
    expect(other.read({ ...subject, filename: "/other/src/unit.ts" })).toEqual({ ...result, filePath: "/other/src/unit.ts" });
    expect(cache.read({ ...subject, bytes: Buffer.from("debugger;") })).toBeNull();
    expect(cache.read({ ...subject, configuration: { rules: { "no-debugger": [0] } } })).toBeNull();
    expect(createLintDiagnosticsCache({ root: "/repo", store, salt: "new-tools" }).read(subject)).toBeNull();
  });

  it.each([false, true])("replays warning diagnostics and current warning limits without parsing again (batch: %s)", async (batchMode) => {
    const fileSystem = createFsFromVolume(new Volume());
    const store = createCheckCache({ directory: "/cache", fileSystem });
    const diagnosticsCache = createLintDiagnosticsCache({ root, salt: "tools", store, batchMode });
    const state = model({ "src/unit.js": "const unused = 1;" });
    const cold = await lintRoot({ ...state, diagnosticsCache });
    expect(cold).toMatchObject({ complete: true, exitCode: 0, warningCount: 1, cacheHits: 0 });
    const warm = await lintRoot({ ...state, maxWarnings: 0,
      diagnosticsCache: createLintDiagnosticsCache({ root, salt: "tools", store, batchMode }),
      nativeBackend: { admit() { throw new Error("Cached warnings must skip parsing"); } }
    });
    expect(warm).toMatchObject({ complete: true, exitCode: 1, warningCount: 1, tooManyWarnings: true, cacheHits: 1 });
    expect(warm.results).toEqual(cold.results);
    state.memory.writeFileSync(root + "/src/unit.js", "export const unused = 1;");
    expect(await lintRoot({ ...state, diagnosticsCache, maxWarnings: 0 }))
      .toMatchObject({ complete: true, exitCode: 0, warningCount: 0, cacheHits: 0 });
  });

  it.each([false, true])("invalidates cached warnings when rules or tools change and rebases checkout paths (batch: %s)", (batchMode) => {
    const { store, subject, result } = fixture();
    const warning = { ...result, messages: [{ ruleId: "no-debugger", severity: 1, message: "Unexpected debugger statement.", line: 1, column: 1 }], warningCount: 1 };
    const cache = createLintDiagnosticsCache({ root: "/repo", store, salt: "tools", batchMode });
    cache.save(subject, warning);
    cache.flush();
    const other = createLintDiagnosticsCache({ root: "/other", store, salt: "tools", batchMode });
    expect(other.read({ ...subject, filename: "/other/src/unit.ts" }))
      .toEqual({ ...warning, filePath: "/other/src/unit.ts" });
    expect(cache.read({ ...subject, configuration: { rules: { "no-debugger": [0] } } })).toBeNull();
    expect(createLintDiagnosticsCache({ root: "/repo", store, salt: "new-tools", batchMode }).read(subject)).toBeNull();
  });

  it("runs processors and type-aware rules fresh and never caches errors or inconsistent warnings", () => {
    const { subject, result, cache } = fixture();
    for (const configuration of [{ ...subject.configuration, processor: {} }, { languageOptions: { parserOptions: { projectService: true } } }]) {
      const special = { ...subject, configuration };
      cache.save(special, result);
      expect(cache.read(special)).toBeNull();
    }
    cache.save(subject, { ...result, errorCount: 1 });
    expect(cache.read(subject)).toBeNull();
    cache.save(subject, { ...result, warningCount: 1 });
    expect(cache.read(subject)).toBeNull();
  });
});
