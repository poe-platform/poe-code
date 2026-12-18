import { expect, it, vi } from "vitest";
import { lintRoot, main, model, root } from "./lint-eslint.fixtures.js";
import { createNativeLintBackend } from "./native-lint-backend.mjs";

const directories = ["packages/leaf/src", "packages/leaf/scripts"];

it("visits only explicit directories, including independently checked packages", async () => {
  const state = model({
    "src/unrelated.js": "missingBinding();",
    "packages/other/src/index.js": "missingBinding();",
    "packages/leaf/tests/test.js": "missingBinding();",
    "packages/leaf/src/index.js": "export const value = 1;",
    "packages/leaf/scripts/check.mjs": "const unused = 1;"
  });
  const readdir = vi.spyOn(state.fileSystem, "readdirSync");
  const result = await lintRoot({ ...state, directories, independentPackages: ["packages/leaf"] });
  expect(result).toMatchObject({ complete: true, exitCode: 0, errorCount: 0, warningCount: 1 });
  expect(result.results.map(result => result.filePath)).toEqual([
    root + "/packages/leaf/scripts/check.mjs", root + "/packages/leaf/src/index.js"
  ]);
  expect(readdir.mock.calls.map(([directory]) => directory)).toEqual(directories.map(directory => root + "/" + directory));
});

it("preserves ignored ancestors and nested ignore boundaries in explicit scopes", async () => {
  const state = model({
    "out/nested/bad.js": "missingBinding();",
    "packages/leaf/src/index.js": "export {};",
    "packages/leaf/src/node_modules/dependency/bad.js": "missingBinding();",
    "packages/leaf/src/generated/bad.js": "missingBinding();"
  });
  const result = await lintRoot({ ...state,
    config: [...state.config, { ignores: ["packages/leaf/src/generated/**"] }],
    directories: ["out/nested", "packages/leaf/src"]
  });
  expect(result).toMatchObject({ complete: true, exitCode: 0, scope: { configured: 1, ignoredDirectories: 3 } });
  expect(state.operations).toEqual([root + "/packages/leaf/src/index.js"]);
});

it("does not count overlapping scopes more than once", async () => {
  const state = model({ "src/nested/current.js": "const unused = 1;" });
  const result = await lintRoot({ ...state, directories: ["src/nested", "src", "src"] });
  expect(result).toMatchObject({ complete: true, warningCount: 1, scope: { linted: 1 } });
});

it("lints an explicit file without reading or traversing its siblings", async () => {
  const state = model({
    "packages/leaf/src/current.js": "missingBinding();",
    "packages/leaf/src/unrelated.js": "missingBinding();"
  });
  const readdir = vi.spyOn(state.fileSystem, "readdirSync");
  const result = await lintRoot({ ...state, directories: ["packages/leaf/src/current.js"], independentPackages: ["packages/leaf"] });
  expect(result).toMatchObject({ complete: true, exitCode: 1, errorCount: 1, scope: { configured: 1, linted: 1 } });
  expect(state.operations).toEqual([root + "/packages/leaf/src/current.js"]);
  expect(readdir).not.toHaveBeenCalled();
});

it("deduplicates files alongside overlapping directories", async () => {
  const state = model({ "src/current.js": "const unused = 1;", "scripts/check.js": "export {};" });
  const result = await lintRoot({ ...state, directories: ["src/current.js", "scripts/check.js", "src", "scripts/check.js"] });
  expect(result).toMatchObject({ complete: true, warningCount: 1, scope: { linted: 2 } });
  expect(state.operations).toHaveLength(2);
});

it("preserves ignored files, ignored ancestors and unconfigured files", async () => {
  const state = model({ "src/ignored.js": "missingBinding();", "out/current.js": "missingBinding();", "src/notes.txt": "notes" });
  const result = await lintRoot({ ...state,
    config: [...state.config, { ignores: ["src/ignored.js"] }],
    directories: ["src/ignored.js", "out/current.js", "src/notes.txt"]
  });
  expect(result).toMatchObject({ complete: true, exitCode: 0, scope: { linted: 0, ignored: 1, ignoredDirectories: 1, unconfigured: 1 } });
  expect(state.operations).toEqual([]);
});

it.each(["missing", "src/current.js/child", "../foreign", "/foreign", "src/../out"])("rejects invalid scope %s", async directory => {
  const state = model({ "src/current.js": "export {};" });
  expect(await lintRoot({ ...state, directories: [directory] })).toMatchObject({ complete: false, exitCode: 2 });
  expect(state.operations).toEqual([]);
});

it("rejects symlink ancestors in explicit scopes", async () => {
  const state = model({ "out/nested/current.js": "missingBinding();" });
  state.volume.symlinkSync("out", root + "/link");
  expect(await lintRoot({ ...state, directories: ["link/nested"] })).toMatchObject({ complete: false, exitCode: 2 });
  expect(state.operations).toEqual([]);
});

it.each(["link.js", "link/current.js"])("rejects explicit file symlinks and symlink ancestors: %s", async file => {
  const state = model({ "src/current.js": "missingBinding();" });
  state.volume.symlinkSync("src", root + "/link");
  state.volume.symlinkSync("src/current.js", root + "/link.js");
  expect(await lintRoot({ ...state, directories: [file] })).toMatchObject({ complete: false, exitCode: 2 });
  expect(state.operations).toEqual([]);
});

it("keeps configuration reads and warning limits on the scoped CLI path", async () => {
  const state = model({
    "package.json": JSON.stringify({ workspaces: ["packages/other"] }),
    "eslint.config.js": "export default [];",
    "packages/leaf/src/current.js": "const unused = 1;",
    "packages/other/src/bad.js": "missingBinding();"
  });
  const stdout = { write: vi.fn() }, stderr = { write: vi.fn() };
  const options = { root, fileSystem: state.fileSystem, loadConfig: async () => ({ default: state.config }), stdout, stderr };
  expect(await main({ ...options, argv: ["packages/leaf/src/current.js", "--format=json", "--max-warnings=0"] })).toBe(1);
  expect(JSON.parse(stdout.write.mock.calls[0][0])).toEqual([
    expect.objectContaining({ filePath: root + "/packages/leaf/src/current.js", warningCount: 1 })
  ]);
  expect(state.operations).toEqual([root + "/package.json", root + "/eslint.config.js", root + "/packages/leaf/src/current.js"]);
  state.volume.unlinkSync(root + "/eslint.config.js");
  expect(await main({ ...options, argv: ["packages/leaf/src"] })).toBe(2);
});

it("retains unsupported rules and custom processors in scoped lint", async () => {
  const state = model({
    "packages/leaf/src/custom.js": "export const forbidden = 1;",
    "packages/leaf/src/processed.js": "export const allowed = 1;"
  });
  const invoke = vi.fn(), confirm = vi.fn();
  const nativeBackend = createNativeLintBackend({ root, fileSystem: state.fileSystem, invoke, confirm,
    catalogue: ["no-undef", "no-unused-vars"].map(value => ({ scope: "eslint", value }))
  });
  const config = [...state.config,
    { files: ["**/custom.js"], rules: {
      "no-restricted-syntax": ["warn", { selector: "Identifier[name='forbidden']", message: "Forbidden name." }]
    } },
    { files: ["**/processed.js"], processor: {
      preprocess: () => ["missingBinding();"], postprocess: messages => messages.flat()
    } }
  ];
  const options = { ...state, config, directories: ["packages/leaf/src"] };
  const expected = await lintRoot(options);
  const actual = await lintRoot({ ...options, nativeBackend });
  expect(actual).toMatchObject({ complete: true, errorCount: 1, warningCount: 1, exitCode: 1 });
  expect(actual.results).toEqual(expected.results);
  expect(invoke).not.toHaveBeenCalled();
  expect(confirm).not.toHaveBeenCalled();
});
