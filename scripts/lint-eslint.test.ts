import { describe, expect, it } from "vitest";
import { lintRoot, model, parseLintArguments, root } from "./lint-eslint.fixtures.js";

describe("root lint", () => {
  it("checks current sources without historical receipts", async () => {
    const state = model({ "src/current.ts": "missingBinding();" });
    const result = await lintRoot(state);
    expect(result).toMatchObject({ complete: true, exitCode: 1, errorCount: 1 });
    expect(state.operations).toEqual([root + "/src/current.ts"]);
  });

  it("prunes ignored and independently checked package directories", async () => {
    const state = model({ "src/current.js": "export {};", "out/ignored.js": "missingBinding();", "packages/leaf/src/index.js": "missingBinding();" });
    const result = await lintRoot({ ...state, independentPackages: ["packages/leaf"] });
    expect(result).toMatchObject({ complete: true, exitCode: 0, errorCount: 0 });
    expect(state.operations).toEqual([root + "/src/current.js"]);
  });

  it("never follows directory or file symlinks", async () => {
    const state = model({ "src/current.js": "export {};", "out/target.js": "missingBinding();" });
    state.volume.symlinkSync("../out", root + "/src/link");
    state.volume.symlinkSync("../out/target.js", root + "/src/link.js");
    expect(await lintRoot(state)).toMatchObject({ complete: true, exitCode: 0 });
    expect(state.operations).toEqual([root + "/src/current.js"]);
  });

  it("preserves read failures and warning limits", async () => {
    const state = model({ "src/current.js": "const unused = 1;" });
    expect(await lintRoot({ ...state, maxWarnings: 0 })).toMatchObject({ exitCode: 1, warningCount: 1, tooManyWarnings: true });
    state.fileSystem.readFileSync = () => { throw new Error("read failed"); };
    expect(await lintRoot(state)).toMatchObject({ complete: false, exitCode: 2, failure: { message: "read failed" } });
  });

  it("preserves supported output, cache, and engine options", () => {
    expect(parseLintArguments([])).toEqual({ format: "stylish", maxWarnings: -1 });
    for (const args of [["--engine=eslint"], ["--engine", "eslint"]]) {
      expect(parseLintArguments(args)).toEqual({ format: "stylish", maxWarnings: -1, engine: "eslint" });
    }
    expect(parseLintArguments(["-f", "json", "--max-warnings", "0", "--no-cache", "--engine", "oxlint"]))
      .toEqual({ format: "json", maxWarnings: 0, cache: false, engine: "oxlint" });
    expect(parseLintArguments(["packages/safe-bash/src", "packages/safe-bash/scripts", "--no-cache"]))
      .toEqual({ format: "stylish", maxWarnings: -1, cache: false, directories: ["packages/safe-bash/src", "packages/safe-bash/scripts"] });
    for (const args of [["--fix"], ["../src"], ["/src"], ["src/../out"], ["src//nested"], ["--format", "custom"], ["--max-warnings", "-2"], ["--engine", "unknown"]]) expect(() => parseLintArguments(args)).toThrow();
  });
});
