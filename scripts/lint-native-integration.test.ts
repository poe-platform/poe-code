import { expect, it, vi } from "vitest";
import { lintRoot, model, root } from "./lint-eslint.fixtures.js";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { createFsFromVolume, Volume } from "memfs";
import { createNativeLintBackend } from "./native-lint-backend.mjs";
import { createLintSelection } from "./lint-selection.mjs";
import config from "../eslint.config.js";

it("matches scoped ESLint warnings, style rules, errors and clean controls with real Oxlint", async () => {
  const checkout = path.resolve(import.meta.dirname, "..");
  const binary = path.join(path.dirname(createRequire(import.meta.url).resolve("oxlint/package.json")), "bin/oxlint");
  const execute = (args, options = {}) => spawnSync(process.execPath, [binary, ...args], {
    ...options, encoding: "utf8", maxBuffer: 16 * 1024 * 1024, timeout: 10000
  });
  const catalogue = execute(["--rules", "--format=json"]);
  expect(catalogue.status).toBe(0);
  const files = {
    [checkout + "/packages/safe-bash/src/warning.ts"]: "const unused = 1; export {};",
    [checkout + "/packages/safe-bash/src/mixed.ts"]: "const unused = 1; debugger; export {};",
    [checkout + "/packages/safe-bash/src/ignored.ts"]: "const ignoredValue = 1; export function identity(_argument: string) {}",
    [checkout + "/packages/safe-bash/src/error.ts"]: "debugger; export {};",
    [checkout + "/packages/safe-bash/src/style.ts"]: "export function value() { let result = 1; return result; }",
    [checkout + "/packages/safe-bash/src/style-clean.ts"]: "export function value() { const result = 1; return result; }",
    [checkout + "/packages/safe-bash/scripts/error.mjs"]: "export const value = missing;",
    [checkout + "/packages/safe-bash/scripts/clean.mjs"]: "export const value = 1;"
  };
  const eslint = createLintSelection(checkout, config).eslint;
  const confirm = vi.fn(async subject => (await eslint.lintText(subject.bytes.toString(), { filePath: subject.filename }))[0]);
  const invoke = vi.fn(async (args, options) => {
    const result = execute(args, options);
    expect([0, 1]).toContain(result.status);
    expect(JSON.parse(result.stdout).number_of_files).toBe(Object.keys(files).length);
    return result;
  });
  const nativeBackend = createNativeLintBackend({ root: checkout, catalogue: JSON.parse(catalogue.stdout), invoke, confirm });
  const fileSystem = createFsFromVolume(Volume.fromJSON({ ...files,
    [checkout + "/packages/safe-bash/tests/excluded.ts"]: "debugger;",
    [checkout + "/packages/safe-bash/src/node_modules/excluded.js"]: "debugger;"
  }));
  const directories = ["packages/safe-bash/src", "packages/safe-bash/scripts"];
  const expected = await lintRoot({ root: checkout, config, fileSystem, directories, maxWarnings: 0 });
  const actual = await lintRoot({ root: checkout, config, fileSystem, directories, nativeBackend, maxWarnings: 0 });
  expect(actual).toMatchObject({ complete: true, errorCount: 4, warningCount: 2, exitCode: 1, tooManyWarnings: true });
  expect(actual.results.map(result => result.filePath).sort()).toEqual(Object.keys(files).sort());
  expect(actual.results.map(result => result.messages)).toEqual(expected.results.map(result => result.messages));
  expect(invoke).toHaveBeenCalledOnce();
  expect(confirm).toHaveBeenCalledTimes(5);
  const warningFile = checkout + "/packages/safe-bash/src/warning.ts";
  const warningsOnly = await lintRoot({ root: checkout, config, directories: ["packages/safe-bash/src"],
    fileSystem: createFsFromVolume(Volume.fromJSON({ [warningFile]: files[warningFile] })),
    nativeBackend: createNativeLintBackend({ root: checkout, catalogue: JSON.parse(catalogue.stdout),
      invoke: async (args, options) => execute(args, options), confirm }), maxWarnings: 0 });
  expect(warningsOnly).toMatchObject({ complete: true, errorCount: 0, warningCount: 1, exitCode: 1, tooManyWarnings: true });
});

it("batches native subjects and retains ESLint fallback subjects", async () => {
  const state = model({
    "src/native.ts": "export const value = 1;",
    "src/fallback.js": "debugger;"
  });
  const lint = vi.fn(async (subjects) =>
    subjects.map((subject) => ({
      filePath: subject.filename,
      messages: [],
      errorCount: 0,
      warningCount: 0
    }))
  );
  const nativeBackend = { admit: (subject) => subject.filename.endsWith("native.ts"), lint };
  const result = await lintRoot({
    root, fileSystem: state.fileSystem,
    config: [...state.config, { files: ["**/*.js"], rules: { "no-debugger": "error" } }],

    nativeBackend
  });
  expect(result.complete).toBe(true);
  expect(lint).toHaveBeenCalledTimes(1);
  expect(lint.mock.calls[0][0]).toEqual([
    expect.objectContaining({
      filename: root + "/src/native.ts",
      bytes: Buffer.from("export const value = 1;")
    })
  ]);
  expect(result.errorCount).toBe(1);
});

it("fails closed when a native batch changes subject identity", async () => {
  const state = model({ "src/native.ts": "export {};" });
  const nativeBackend = {
    admit: (subject) => subject.filename.endsWith("native.ts"),
    lint: async () => [{ filePath: "/foreign.ts", messages: [], errorCount: 0, warningCount: 0 }]
  };
  const result = await lintRoot({
    root, fileSystem: state.fileSystem,
    config: state.config,

    nativeBackend
  });
  expect(result.exitCode).toBe(2);
  expect(result.complete).toBe(false);
});

it("keeps native bytes when the diagnostics cache misses", async () => {
  const state = model({ "src/native.ts": "export const value = 1;" });
  const nativeBackend = {
    admit: (subject) => subject.filename.endsWith("native.ts"),
    lint: async (subjects) => {
      expect(subjects[0].bytes.toString()).toBe("export const value = 1;");
      return subjects.map(subject => ({ filePath: subject.filename, messages: [], errorCount: 0, warningCount: 0 }));
    }
  };
  const diagnosticsCache = { read: () => undefined, save: () => {}, flush: () => {} };
  const result = await lintRoot({ root, fileSystem: state.fileSystem, config: state.config,  nativeBackend, diagnosticsCache });
  expect(result.failure).toBeNull();
  expect(result.complete).toBe(true);
});
