import { createFsFromVolume, Volume } from "memfs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createWorkspaceTestPlan, parseWorkspaceArguments } from "./build-workspaces.mjs";
import { packageChecks } from "./ci-packages.mjs";

function fixture() {
  const manifests = {
    "package.json": { name: "root", workspaces: ["packages/*"], scripts: { "test:unit": "root-tests" } },
    "turbo.json": { tasks: { build: { dependsOn: ["^build"] }, "virtual-bash#test:unit": { dependsOn: ["build"] } } },
    "packages/safe-bash-docx-engine/package.json": { name: "safe-bash-docx-engine", scripts: { "test:unit": "docx-tests" }, dependencies: { portable: "*" } },
    "packages/consumer/package.json": { name: "consumer", scripts: { "test:unit": "consumer-tests" }, optionalDependencies: { "safe-bash-docx-engine": "*" } },
    "packages/portable/package.json": { name: "portable", scripts: { build: "portable-build" } },
    "packages/bash/package.json": { name: "virtual-bash", scripts: { build: "bash-build", "test:unit": "bash-tests" }, devDependencies: { portable: "*" } },
    "packages/js/package.json": { name: "safe-js", scripts: { "test:unit": "js-tests" } }
  };
  return { fileSystem: createFsFromVolume(Volume.fromJSON(Object.fromEntries(Object.entries(manifests).map(([name, value]) => ["/repo/" + name, JSON.stringify(value)])))) };
}

function selected(changedFiles: string[]) {
  return createWorkspaceTestPlan("/repo", { ...fixture(), changedFiles }).testStages.map(stage => stage.name);
}

describe("change-based unit scope", () => {
  it("limits root releases to local dependencies, including buildless test owners", () => {
    const options = fixture();
    options.fileSystem.writeFileSync("/repo/package.json", JSON.stringify({
      name: "root", workspaces: ["packages/*"], dependencies: { consumer: "*" },
      scripts: { "test:unit": "root-tests" }
    }));
    const plan = createWorkspaceTestPlan("/repo", options);
    const release = packageChecks(plan, null, { rootOnly: true });
    expect([...release.packages, ...release.safe].flatMap(group => group.workspaces).sort())
      .toEqual([".", "consumer", "safe-bash-docx-engine"]);
    const ci = packageChecks(plan, null);
    expect([...ci.packages, ...ci.safe].flatMap(group => group.workspaces)).toContain("virtual-bash");
  });

  it("batches every selected task once and keeps cache groups stable across selections", () => {
    const root = path.resolve(import.meta.dirname, "..");
    const plan = createWorkspaceTestPlan(root);
    const full = packageChecks(plan, null);
    const groups = [...full.packages, ...full.safe];
    const expected = [".", ...plan.workspaces.filter(workspace => workspace.manifest.scripts?.["test:unit"] && !["@poe-platform/safe-bash", "@poe-code/safe-bash-rust"].includes(workspace.name)).map(workspace => workspace.name)];
    expect(groups.flatMap(group => group.workspaces).sort()).toEqual(expected.sort());
    expect(groups.length).toBeLessThanOrEqual(17);
    expect(groups.find(group => group.workspaces.includes("."))?.workspaces).toEqual(["."]);
    expect(full.bash).toBe(false);
    const focused = packageChecks(plan, ["packages/toolcraft/src/index.test.ts"]);
    for (const group of [...focused.packages, ...focused.safe]) {
      const original = groups.find(candidate => candidate.group === group.group)!;
      expect(group.workspaces.every(workspace => original.workspaces.includes(workspace))).toBe(true);
    }
  });

  it("selects package checks without a per-package Node version policy", () => {
    const plan = createWorkspaceTestPlan("/repo", fixture());
    const checks = packageChecks(plan, ["packages/safe-bash-docx-engine/src/fields.ts"]);
    expect(checks.packages.flatMap(group => group.workspaces).sort()).toEqual([".", "consumer"]);
    expect(checks.safe.flatMap(group => group.workspaces)).toEqual(["safe-bash-docx-engine"]);
    expect(checks.bash).toBe(false);
  });

  it("keeps independent package source and test edits out of root consumer checks", () => {
    const root = path.resolve(import.meta.dirname, "..");
    for (const file of ["packages/safe-bash-docx-engine/src/fields.ts", "packages/safe-bash-docx-engine/src/fields.test.ts", "packages/safe-bash/src/shell.ts"]) {
      const plan = createWorkspaceTestPlan(root, { changedFiles: [file] });
      expect(plan.testStages).toEqual([]);
      expect(plan.buildStages).toEqual([]);
    }
  });

  it("retains declared external task inputs without creating build dependency cycles", () => {
    const options = fixture();
    options.fileSystem.writeFileSync("/repo/turbo.json", JSON.stringify({ tasks: {
      build: { dependsOn: ["^build"] },
      "virtual-bash#test:unit": { dependsOn: ["build"] },
      "safe-bash-docx-engine#test:unit": { inputs: ["$TURBO_DEFAULT$", "$TURBO_ROOT$/packages/bash/src/**"] }
    } }));
    const plan = createWorkspaceTestPlan("/repo", { ...options, changedFiles: ["packages/bash/src/shell.ts"] });
    expect(plan.testStages.map(stage => stage.name)).toEqual(["root", "virtual-bash", "safe-bash-docx-engine"]);
    expect(plan.buildStages.map(stage => stage.name)).toEqual(["portable", "virtual-bash"]);
    expect(createWorkspaceTestPlan("/repo", { ...options, changedFiles: ["packages/bash/tests/shell.test.ts"] }).testStages.map(stage => stage.name))
      .toEqual(["root", "virtual-bash"]);
  });

  it("retains live Markdown task inputs and declared global inputs", () => {
    const options = fixture();
    options.fileSystem.writeFileSync("/repo/turbo.json", JSON.stringify({
      globalDependencies: ["docs/shared/*.md"],
      tasks: { build: { dependsOn: ["^build"] }, "safe-bash-docx-engine#test:unit": { inputs: ["$TURBO_ROOT$/docs/fixtures/*.md"] } }
    }));
    expect(createWorkspaceTestPlan("/repo", { ...options, changedFiles: ["docs/fixtures/input.md"] }).testStages.map(stage => stage.name))
      .toEqual(["root", "safe-bash-docx-engine"]);
    expect(createWorkspaceTestPlan("/repo", { ...options, changedFiles: ["docs/shared/settings.md"] }).testStages.map(stage => stage.name))
      .toEqual(["root", "virtual-bash", "consumer", "safe-js", "safe-bash-docx-engine"]);
    options.fileSystem.writeFileSync("/repo/turbo.json", JSON.stringify({ tasks: {
      build: { dependsOn: ["^build"] }, "//#test:unit": { inputs: ["$TURBO_ROOT$/docs/fixtures/*.md"] }
    } }));
    expect(createWorkspaceTestPlan("/repo", { ...options, changedFiles: ["docs/fixtures/input.md"] }).testStages.map(stage => stage.name))
      .toEqual(["root"]);
  });

  it("propagates external build inputs through workspaces without their own tests", () => {
    const options = fixture();
    options.fileSystem.writeFileSync("/repo/turbo.json", JSON.stringify({ tasks: {
      build: { dependsOn: ["^build"] },
      "portable#build": { dependsOn: ["^build"], inputs: ["$TURBO_DEFAULT$", "$TURBO_ROOT$/packages/js/src/**"] }
    } }));
    expect(createWorkspaceTestPlan("/repo", { ...options, changedFiles: ["packages/js/src/native.rs"] }).testStages.map(stage => stage.name))
      .toEqual(["root", "virtual-bash", "consumer", "safe-js", "safe-bash-docx-engine"]);
  });

  it("uses the full plan when external input matching is unavailable or ambiguous", () => {
    const options = fixture();
    for (const input of ["../bash/src/**", "$TURBO_ROOT$/packages/bash/src/**"]) {
      options.fileSystem.writeFileSync("/repo/turbo.json", JSON.stringify({ tasks: {
        build: { dependsOn: ["^build"] }, "safe-bash-docx-engine#test:unit": { inputs: [input] }
      } }));
      const native = Object.getOwnPropertyDescriptor(path, "matchesGlob");
      Object.defineProperty(path, "matchesGlob", { configurable: true, value: undefined });
      try {
        expect(createWorkspaceTestPlan("/repo", { ...options, changedFiles: ["packages/bash/src/shell.ts"] }).testStages.map(stage => stage.name))
          .toEqual(["root", "virtual-bash", "consumer", "safe-js", "safe-bash-docx-engine"]);
      } finally {
        if (native) Object.defineProperty(path, "matchesGlob", native);
        else Reflect.deleteProperty(path, "matchesGlob");
      }
    }
  });

  it("runs changed packages, their transitive consumers and root ownership", () => {
    expect(selected(["packages/safe-bash-docx-engine/src/fields.ts"])).toEqual(["root", "consumer", "safe-bash-docx-engine"]);
  });

  it("retains affected native suites when their dependency changes", () => {
    expect(selected(["packages/portable/src/xml.ts"])).toEqual(["root", "virtual-bash", "consumer", "safe-bash-docx-engine"]);
  });

  it("does not propagate isolated test edits to consumers", () => {
    expect(selected(["packages/safe-bash-docx-engine/src/fields.test.ts"])).toEqual(["root", "safe-bash-docx-engine"]);
    expect(selected(["packages/safe-bash-docx-engine/tests/fields.schema-test.ts"])).toEqual(["root", "safe-bash-docx-engine"]);
  });

  it.each(["js", "mjs", "cjs", "mts", "cts", "tsx", "jsx"])("keeps isolated .test.%s changes scoped to their test owner", extension => {
    expect(selected([`packages/safe-bash-docx-engine/tests/fields.test.${extension}`]))
      .toEqual(["root", "safe-bash-docx-engine"]);
  });

  it("falls back to the full plan for shared configuration or unknown ownership", () => {
    for (const filename of ["package.json", "package-lock.json", "vitest.config.ts", "tests/setup.ts", "scripts/build-workspaces.mjs", "packages/removed/src/file.ts", ".github/workflows/ci.yml"]) {
      expect(selected([filename]), filename).toEqual(["root", "virtual-bash", "consumer", "safe-js", "safe-bash-docx-engine"]);
    }
  });

  it("keeps root source and test edits scoped to their owner", () => {
    expect(selected(["src/cli/command.test.ts"])).toEqual(["root"]);
    expect(selected(["src/cli/command.ts"])).toEqual(["root"]);
  });

  it("retains consumers that explicitly declare root source inputs", () => {
    const options = fixture();
    options.fileSystem.writeFileSync("/repo/turbo.json", JSON.stringify({ tasks: {
      build: { dependsOn: ["^build"] },
      "portable#build": { dependsOn: ["^build"], inputs: ["$TURBO_DEFAULT$", "$TURBO_ROOT$/src/shared/**"] }
    } }));
    expect(createWorkspaceTestPlan("/repo", { ...options, changedFiles: ["src/shared/schema.ts"] }).testStages.map(stage => stage.name))
      .toEqual(["root", "virtual-bash", "consumer", "safe-bash-docx-engine"]);
  });

  it("does not schedule unrelated Rust or Safe package suites for provider changes", () => {
    const plan = createWorkspaceTestPlan(path.resolve(import.meta.dirname, ".."));
    expect(packageChecks(plan, ["src/providers/goose.ts"])).toEqual({
      packages: [{ group: "root", workspaces: ["."] }], safe: [], bash: false
    });
  });

  it("keeps root script test edits scoped and treats package test helpers as shared", () => {
    expect(selected(["scripts/build-workspaces.test.ts"])).toEqual(["root"]);
    expect(selected(["packages/safe-bash-docx-engine/tests/fixtures/text.ts"])).toEqual(["root", "virtual-bash", "consumer", "safe-js", "safe-bash-docx-engine"]);
  });

  it("reports no work for an unchanged checkout or documentation-only changes", () => {
    for (const files of [[], ["docs/plans/test-performance.md"], ["README.md"]]) expect(selected(files)).toEqual([]);
  });

  it("retains the full plan for test inputs and executable files under docs", () => {
    for (const filename of ["docs/plans/qualify-realms-and-recovery/legacy-v8.json", "docs/fixtures/input.docx", "docs/audit/check.mjs"]) {
      expect(selected([filename]), filename).toEqual(["root", "virtual-bash", "consumer", "safe-js", "safe-bash-docx-engine"]);
    }
  });

  it("unions changes and admits new package tasks from current manifests", () => {
    const fixtureOptions = fixture();
    fixtureOptions.fileSystem.mkdirSync("/repo/packages/new", { recursive: true });
    fixtureOptions.fileSystem.writeFileSync("/repo/packages/new/package.json", JSON.stringify({ name: "new", scripts: { "test:unit": "new-tests" }, dependencies: { consumer: "*" } }));
    expect(createWorkspaceTestPlan("/repo", { ...fixtureOptions, changedFiles: ["packages/safe-bash-docx-engine/src/fields.ts", "packages/js/test/case.test.ts"] }).testStages.map(stage => stage.name))
      .toEqual(["root", "consumer", "safe-js", "new", "safe-bash-docx-engine"]);
  });

  it("refuses unsafe paths and ambiguous selection combinations", () => {
    for (const changedFiles of [["../outside.ts"], ["/absolute.ts"], ["a\u0000b"]]) {
      expect(() => createWorkspaceTestPlan("/repo", { ...fixture(), changedFiles })).toThrow();
    }
    for (const extra of [{ workspaces: ["safe-bash-docx-engine"] }, { ciGroup: "fresh" }, { excludeWorkspace: "virtual-bash" }]) {
      expect(() => createWorkspaceTestPlan("/repo", { ...fixture(), changedFiles: [], ...extra })).toThrow();
    }
  });

  it("parses an explicit comparison reference separately from test-tool options", () => {
    expect(parseWorkspaceArguments(["--test-unit", "--changed-since=HEAD~1", "--", "--reporter=json"]))
      .toMatchObject({ changedSince: "HEAD~1", testArguments: ["--reporter=json"] });
    for (const args of [["--changed-since="], ["--changed-since=-bad"], ["--changed-since=HEAD", "--workspace=safe-bash-docx-engine"], ["--changed-since=HEAD", "--changed-since=main"]]) {
      expect(() => parseWorkspaceArguments(["--test-unit", ...args])).toThrow();
    }
  });
});
