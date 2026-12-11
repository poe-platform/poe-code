import { createFsFromVolume, Volume } from "memfs";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { prewarmNativeNodeTestWorkspaces, runSharedVitest, sharedVitestStages } from "./test-vitest-workspaces.mjs";
import { createCheckCache } from "./check-cache.mjs";

const mocks = vi.hoisted(() => ({ createVitest: vi.fn(), reportStarted: vi.fn(), reportFinished: vi.fn(), reportModule: vi.fn(), reporterOptions: vi.fn() }));
vi.mock("vitest/node", () => ({
  createVitest: mocks.createVitest,
  DefaultReporter: class {
    constructor(options: unknown) {
      mocks.reporterOptions(options);
    }
    onTestRunStart(specifications: unknown) {
      mocks.reportStarted(specifications);
    }
    onTestRunEnd(files: unknown, errors: unknown, reason: unknown) {
      mocks.reportFinished(files, errors, reason);
    }
    printTestModule(module: unknown) {
      mocks.reportModule(module);
    }
    onTestModuleEnd(module: unknown) {
      this.printTestModule(module);
    }
  }
}));

function fixture() {
  const fileSystem = createFsFromVolume(Volume.fromJSON({
    "/repo/package.json": JSON.stringify({ workspaces: ["packages/*"] }),
    "/repo/packages/alpha/package.json": JSON.stringify({ scripts: { "test:unit": "cd ../.. && vitest run packages/alpha/src" } }),
    "/repo/packages/alpha/src/unit.test.ts": "",
    "/repo/packages/beta/package.json": JSON.stringify({ scripts: { "test:unit": "cd ../.. && vitest run --passWithNoTests packages/beta/src" } }),
    "/repo/packages/beta/src/unit.test.ts": "",
    "/repo/packages/native/package.json": JSON.stringify({ scripts: { "test:unit": "node --test" } })
  })) as unknown as typeof import("node:fs");
  const plan = {
    root: "/repo",
    rootManifest: {
      name: "root",
      scripts: {
        "test:unit": "vitest run --config vitest.root.config.ts",
        "test:unit:shared": "node scripts/test-vitest-workspaces.mjs"
      } as Record<string, string>
    },
    concurrency: 1,
    testArguments: [] as string[],
    testStages: [
      { id: "//#test:unit", name: "root", path: null, event: "test:unit" },
      { id: "alpha#test:unit", name: "alpha", path: "packages/alpha", event: "test:unit" },
      { id: "native#test:unit", name: "native", path: "packages/native", event: "test:unit" },
      { id: "beta#test:unit", name: "beta", path: "packages/beta", event: "test:unit" }
    ],
    buildStages: [{ id: "native#build", name: "native", path: "packages/native" }]
  };
  return { fileSystem, plan };
}

describe("shared Vitest task selection", () => {
  it("combines only compatible Vitest tasks while retaining native tasks and build prerequisites", () => {
    const { fileSystem, plan } = fixture();
    const before = structuredClone(plan);
    const stages = sharedVitestStages(plan, fileSystem);
    expect(stages).toHaveLength(2);
    expect(stages[0]).toMatchObject({ id: "//#test:unit", path: null, event: "test:unit:shared" });
    expect(stages[0].phases).toEqual([
      { name: "root", path: null, selectors: [], passWithNoTests: false },
      { name: "alpha", path: "packages/alpha", selectors: ["packages/alpha/src"], passWithNoTests: false },
      { name: "beta", path: "packages/beta", selectors: ["packages/beta/src"], passWithNoTests: true }
    ]);
    expect(stages[1]).toBe(plan.testStages[2]);
    expect(plan).toEqual(before);
  });

  it("keeps explicit worker pools on the native workspace route even without hooks", () => {
    const { fileSystem, plan } = fixture();
    fileSystem.writeFileSync("/repo/packages/alpha/package.json", JSON.stringify({
      scripts: { "test:unit": "cd ../.. && vitest run packages/alpha/src --pool=forks" }
    }));
    const stages = sharedVitestStages(plan, fileSystem);
    expect(stages[0].phases.map(phase => phase.name)).toEqual(["root", "beta"]);
    expect(stages[1]).toBe(plan.testStages[1]);
  });

  for (const hook of ["pretest:unit", "posttest:unit"]) {
    it(`keeps a workspace ${hook} on its native npm route`, () => {
      const { fileSystem, plan } = fixture();
      fileSystem.writeFileSync("/repo/packages/alpha/package.json", JSON.stringify({
        scripts: { "test:unit": "cd ../.. && vitest run packages/alpha/src", [hook]: "node hook.mjs" }
      }));
      const stages = sharedVitestStages(plan, fileSystem);
      expect(stages.map(stage => stage.name)).toEqual(["root", "alpha", "native"]);
      expect(stages[0].phases.map(phase => phase.name)).toEqual(["root", "beta"]);
      expect(stages[1]).toBe(plan.testStages[1]);
    });
  }

  for (const hook of ["pretest:unit", "posttest:unit", "pretest:unit:shared", "posttest:unit:shared"]) {
    it(`does not replace a root ${hook} lifecycle`, () => {
      const { fileSystem, plan } = fixture();
      plan.rootManifest.scripts[hook] = "node hook.mjs";
      expect(sharedVitestStages(plan, fileSystem)).toBe(plan.testStages);
    });
  }

  it("leaves explicit test arguments on the existing native route", () => {
    const { fileSystem, plan } = fixture();
    plan.testArguments = ["--reporter=json", "--testNamePattern=selected"];
    expect(sharedVitestStages(plan, fileSystem)).toBe(plan.testStages);
  });

  it("retains the shared context when native workspace tasks run concurrently", () => {
    const { fileSystem, plan } = fixture();
    plan.concurrency = 4;
    const stages = sharedVitestStages(plan, fileSystem);
    expect(stages).toHaveLength(2);
    expect(stages[0].phases.map(phase => phase.name)).toEqual(["root", "alpha", "beta"]);
    expect(stages[1].name).toBe("native");
  });

  it("shares explicitly selected workspace phases without running root tests", () => {
    const { fileSystem, plan } = fixture();
    plan.testStages = plan.testStages.filter(stage => stage.path !== null);
    const stages = sharedVitestStages({ ...plan, ciGroup: "cached" }, fileSystem);
    expect(stages[0].path).toBeNull();
    expect(stages[0].phases.map(phase => phase.name)).toEqual(["alpha", "beta"]);
    expect(stages[0].testArguments).toEqual(["--ci-group=cached", "packages/alpha", "packages/beta"]);
  });

  it("shares selected workspace phases and reconstructs their selection in the child", () => {
    const { fileSystem, plan } = fixture();
    plan.testStages = plan.testStages.filter(stage => stage.path !== null);
    const stages = sharedVitestStages({ ...plan, selectedWorkspaces: ["alpha", "beta", "native"] }, fileSystem);
    expect(stages[0].path).toBeNull();
    expect(stages[0].phases.map(phase => phase.name)).toEqual(["alpha", "beta"]);
    expect(stages[0].testArguments).toEqual(["--workspace=alpha", "--workspace=beta", "--workspace=native", "packages/alpha", "packages/beta"]);
  });

  it("shares one hook-free workspace when exact files are selected", () => {
    const { fileSystem, plan } = fixture();
    plan.testStages = [plan.testStages[1]];
    const stages = sharedVitestStages({ ...plan, selectedWorkspaces: ["alpha"], testFiles: ["packages/alpha/src/unit.test.ts"] }, fileSystem);
    expect(stages[0].event).toBe("test:unit:shared");
    expect(stages[0].testArguments).toEqual(["--workspace=alpha", "--test-file=packages/alpha/src/unit.test.ts", "packages/alpha"]);
  });

  for (const [workspace, index] of [["alpha", 1], [".", 0]] as const) {
    it(`uses the cached runner when only ${workspace} is selected`, () => {
      const { fileSystem, plan } = fixture();
      const selected = plan.testStages[index];
      plan.testStages = [selected];
      const stages = sharedVitestStages({ ...plan, selectedWorkspaces: [workspace] }, fileSystem);
      expect(stages).toHaveLength(1);
      expect(stages[0].event).toBe("test:unit:shared");
      expect(stages[0].phases.map(phase => phase.name)).toEqual([selected.name]);
      expect(stages[0].testArguments).toEqual([`--workspace=${workspace}`, selected.path ?? "."]);
    });
  }

  it("requires the declared shared command and supported root selection", () => {
    for (const field of ["test:unit", "test:unit:shared"]) {
      const { fileSystem, plan } = fixture();
      plan.rootManifest.scripts[field] = "node custom.mjs";
      expect(sharedVitestStages(plan, fileSystem)).toBe(plan.testStages);
    }
  });

  it("does not add excluded or undeclared tasks back into the plan", () => {
    const { fileSystem, plan } = fixture();
    plan.testStages = plan.testStages.filter(stage => stage.name !== "beta");
    const stages = sharedVitestStages(plan, fileSystem);
    expect(stages[0].phases.map(phase => phase.name)).toEqual(["root", "alpha"]);
  });

  it("keeps custom workspace configuration on its original route", () => {
    const { fileSystem, plan } = fixture();
    fileSystem.writeFileSync("/repo/packages/alpha/package.json", JSON.stringify({
      scripts: { "test:unit": "cd ../.. && vitest run --config custom.config.ts packages/alpha/src" }
    }));
    const stages = sharedVitestStages(plan, fileSystem);
    expect(stages[0].phases.map(phase => phase.name)).toEqual(["root", "beta"]);
    expect(stages[1]).toBe(plan.testStages[1]);
  });

  it("does not add a shared process when there is only the root task", () => {
    const { fileSystem, plan } = fixture();
    plan.testStages = plan.testStages.filter(stage => stage.path === null);
    expect(sharedVitestStages(plan, fileSystem)).toBe(plan.testStages);
  });
});

describe("batched shared Vitest execution", () => {
  const rootFile = { moduleId: "/repo/src/root.test.ts" };
  const alphaFile = { moduleId: "/repo/packages/alpha/src/unit.test.ts" };
  const betaFile = { moduleId: "/repo/packages/beta/src/unit.test.ts" };
  const phases = [
    { name: "root", path: null, selectors: [], passWithNoTests: false },
    { name: "alpha", path: "packages/alpha", selectors: ["packages/alpha/src"], passWithNoTests: false },
    { name: "beta", path: "packages/beta", selectors: ["packages/beta/src"], passWithNoTests: true }
  ];

  function contexts() {
    const discovery = {
      globTestSpecifications: vi.fn(async () => [rootFile]),
      close: vi.fn(async () => undefined)
    };
    const execution = {
      config: { pool: "threads", maxWorkers: 2, isolate: true, poolOptions: {}, globalSetup: [], coverage: { enabled: false } },
      standalone: vi.fn(async () => undefined),
      globTestSpecifications: vi.fn(async (filters?: string[]) => filters === undefined
        ? [rootFile, alphaFile, betaFile]
        : filters[0].startsWith("/repo/") ? [rootFile, alphaFile, betaFile].filter(file => filters.includes(file.moduleId))
          : filters[0] === "packages/alpha/src" ? [alphaFile] : [betaFile]),
      runTestSpecifications: vi.fn(async (_specifications: unknown[], _allTestsRun: boolean) => ({ testModules: [{ ok: (): boolean => true }], unhandledErrors: [] as Error[] })),
      close: vi.fn(async () => undefined),
      snapshot: { summary: {} },
      state: { getTestModules: vi.fn(() => [rootFile, alphaFile, betaFile]) }
    };
    mocks.createVitest.mockResolvedValueOnce(discovery).mockResolvedValueOnce(execution);
    return { discovery, execution };
  }

  beforeEach(() => {
    mocks.createVitest.mockReset();
    mocks.reportStarted.mockReset();
    mocks.reportFinished.mockReset();
    mocks.reportModule.mockReset();
    mocks.reporterOptions.mockReset();
  });

  it("caches workspace results separately and batches only misses while root checks stay fresh", async () => {
    const { fileSystem } = fixture();
    const cacheStore = createCheckCache({ directory: "/cache", fileSystem });
    const fingerprints = new Map([["alpha", "a".repeat(64)], ["beta", "b".repeat(64)]]);
    const first = contexts();
    first.execution.runTestSpecifications.mockResolvedValueOnce({ testModules: [rootFile, alphaFile, betaFile].map(file => ({ ...file, ok: () => true })), unhandledErrors: [] });
    await runSharedVitest("/repo", phases, { cacheStore, fingerprints });
    const second = contexts();
    await runSharedVitest("/repo", phases, { cacheStore, fingerprints });
    expect(second.execution.runTestSpecifications).toHaveBeenCalledExactlyOnceWith([rootFile], false);
    const third = contexts();
    await runSharedVitest("/repo", phases, { cacheStore, fingerprints: new Map([...fingerprints, ["alpha", "c".repeat(64)]]) });
    expect(third.execution.runTestSpecifications).toHaveBeenCalledExactlyOnceWith([rootFile, alphaFile], false);
  });

  it("does not cache successful unit results under inputs that changed during execution", async () => {
    const { fileSystem } = fixture();
    const cacheStore = createCheckCache({ directory: "/cache", fileSystem });
    const fingerprints = new Map([["alpha", "a".repeat(64)], ["beta", "b".repeat(64)]]);
    const first = contexts();
    first.execution.runTestSpecifications.mockImplementationOnce(async () => {
      fingerprints.set("alpha", "c".repeat(64));
      return { testModules: [rootFile, alphaFile, betaFile].map(file => ({ ...file, ok: () => true })), unhandledErrors: [] };
    });
    await runSharedVitest("/repo", phases, { cacheStore, fingerprints });
    fingerprints.set("alpha", "a".repeat(64));
    const second = contexts();
    await runSharedVitest("/repo", phases, { cacheStore, fingerprints });
    expect(second.execution.runTestSpecifications).toHaveBeenCalledExactlyOnceWith([rootFile, alphaFile], false);
  });

  it("keeps explicitly uncached workspace phases fresh even with a successful record", async () => {
    const { fileSystem } = fixture();
    const cacheStore = createCheckCache({ directory: "/cache", fileSystem });
    const fingerprints = new Map([["alpha", "a".repeat(64)], ["beta", "b".repeat(64)]]);
    const first = contexts();
    first.execution.runTestSpecifications.mockResolvedValueOnce({ testModules: [rootFile, alphaFile, betaFile].map(file => ({ ...file, ok: () => true })), unhandledErrors: [] });
    await runSharedVitest("/repo", phases, { cacheStore, fingerprints });
    const second = contexts();
    await runSharedVitest("/repo", phases.map(phase => phase.name === "alpha" ? { ...phase, cache: false } : phase), { cacheStore, fingerprints });
    expect(second.execution.runTestSpecifications).toHaveBeenCalledExactlyOnceWith([rootFile, alphaFile], false);
  });

  it("releases each bounded runner before continuing and caches only complete workspace execution", async () => {
    const { fileSystem } = fixture();
    const cacheStore = createCheckCache({ directory: "/cache", fileSystem });
    const fingerprints = new Map([["alpha", "a".repeat(64)], ["beta", "b".repeat(64)]]);
    const first = contexts();
    const continuation = () => ({
      ...first.execution,
      globTestSpecifications: vi.fn(async () => [rootFile, alphaFile, betaFile]),
      standalone: vi.fn(async () => undefined),
      close: vi.fn(async () => undefined),
      runTestSpecifications: vi.fn(async (files: typeof rootFile[]) => ({ testModules: files.map(file => ({ ...file, ok: () => true })), unhandledErrors: [] }))
    });
    const second = continuation(), third = continuation();
    first.execution.runTestSpecifications.mockImplementation(second.runTestSpecifications);
    mocks.createVitest.mockImplementationOnce(async () => {
      expect(first.execution.close).toHaveBeenCalledOnce();
      return second;
    }).mockImplementationOnce(async () => {
      expect(second.close).toHaveBeenCalledOnce();
      return third;
    });
    await runSharedVitest("/repo", phases, { cacheStore, fingerprints, batchSize: 1 });
    expect(third.close).toHaveBeenCalledOnce();
    expect(first.execution.globTestSpecifications).toHaveBeenCalledWith([rootFile.moduleId]);
    expect(first.execution.runTestSpecifications).toHaveBeenCalledExactlyOnceWith([rootFile], false);
    expect(third.runTestSpecifications).toHaveBeenCalledExactlyOnceWith([betaFile], false);
    const warm = contexts();
    await runSharedVitest("/repo", phases, { cacheStore, fingerprints });
    expect(warm.execution.runTestSpecifications).toHaveBeenCalledExactlyOnceWith([rootFile], false);
  });

  it("runs production batches in fresh processes and caches only complete workspace results", async () => {
    const { fileSystem } = fixture();
    const cacheStore = createCheckCache({ directory: "/cache", fileSystem });
    const fingerprints = new Map([["alpha", "a".repeat(64)], ["beta", "b".repeat(64)]]);
    const first = contexts();
    const runBatch = vi.fn(async (_root, files) => {
      expect(first.execution.close).toHaveBeenCalledOnce();
      return files;
    });
    await runSharedVitest("/repo", phases, { cacheStore, fingerprints, runBatch, batchSize: 1 });
    expect(first.execution.runTestSpecifications).not.toHaveBeenCalled();
    expect(runBatch).toHaveBeenCalledTimes(3);
    const second = contexts();
    await runSharedVitest("/repo", phases, { cacheStore, fingerprints, runBatch });
    expect(second.execution.runTestSpecifications).not.toHaveBeenCalled();
    expect(runBatch).toHaveBeenLastCalledWith("/repo", [rootFile.moduleId]);
  });

  it("caches completed earlier workspace batches when a later batch fails", async () => {
    const { fileSystem } = fixture();
    const cacheStore = createCheckCache({ directory: "/cache", fileSystem });
    const fingerprints = new Map([["alpha", "a".repeat(64)], ["beta", "b".repeat(64)]]);
    contexts();
    const runBatch = vi.fn(async (_root, files) => {
      if (files.includes(betaFile.moduleId)) throw new Error("beta batch failed");
      return files;
    });
    await expect(runSharedVitest("/repo", phases, { cacheStore, fingerprints, runBatch, batchSize: 1 })).rejects.toThrow("beta batch failed");
    contexts();
    runBatch.mockImplementation(async (_root, files) => files);
    await runSharedVitest("/repo", phases, { cacheStore, fingerprints, runBatch });
    expect(runBatch).toHaveBeenLastCalledWith("/repo", [rootFile.moduleId, betaFile.moduleId]);
  });

  it.each([false, true])("resumes successful isolated files and reports remaining files with source cache %s", async (sourceCache) => {
    const { fileSystem } = fixture();
    const cacheStore = createCheckCache({ directory: "/cache", fileSystem });
    const fingerprints = Object.assign(new Map([["alpha", "a".repeat(64)], ["beta", "b".repeat(64)]]), {
      ...(sourceCache ? { sourceFingerprints: new Map([["alpha", "s".repeat(64)]]) } : {})
    });
    const output = vi.spyOn(console, "log").mockImplementation(() => undefined);
    onTestFinished(() => output.mockRestore());
    const laterAlpha = { moduleId: "/repo/packages/alpha/src/later.test.ts" };
    function prepare() {
      const runner = contexts();
      runner.execution.globTestSpecifications.mockImplementation(async (filters?: string[]) => {
        const files = [rootFile, alphaFile, laterAlpha, betaFile];
        if (filters === undefined) return files;
        return filters[0].startsWith("/repo/") ? files.filter(file => filters.includes(file.moduleId))
          : filters[0] === "packages/alpha/src" ? [alphaFile, laterAlpha] : [betaFile];
      });
    }
    prepare();
    const firstBatch = vi.fn(async (_root: string, files: string[]) => {
      if (files.includes(laterAlpha.moduleId)) throw new Error("isolated runner interrupted");
      return files;
    });
    await expect(runSharedVitest("/repo", phases, { cacheStore, fingerprints, fileSystem, runBatch: firstBatch, batchSize: 1 })).rejects.toThrow("isolated runner interrupted");
    output.mockClear();
    prepare();
    const resumedBatch = vi.fn(async (_root: string, files: string[]) => files);
    await runSharedVitest("/repo", phases, { cacheStore, fingerprints, fileSystem, runBatch: resumedBatch });
    expect(output).toHaveBeenCalledWith("Unit workspace alpha: running 1 files (1 isolated files cached)");
    expect(resumedBatch).toHaveBeenCalledExactlyOnceWith("/repo", [rootFile.moduleId, laterAlpha.moduleId, betaFile.moduleId]);
    prepare();
    const changedBatch = vi.fn(async (_root: string, files: string[]) => files);
    await runSharedVitest("/repo", phases, { cacheStore, fingerprints: new Map([...fingerprints, ["alpha", "c".repeat(64)]]), runBatch: changedBatch });
    expect(changedBatch).toHaveBeenCalledExactlyOnceWith("/repo", [rootFile.moduleId, alphaFile.moduleId, laterAlpha.moduleId]);
  });

  it("does not cache a batch after failed execution or cleanup", async () => {
    const { fileSystem } = fixture();
    const cacheStore = createCheckCache({ directory: "/cache", fileSystem });
    const fingerprints = new Map([["alpha", "a".repeat(64)], ["beta", "b".repeat(64)]]);
    const first = contexts();
    first.execution.runTestSpecifications.mockResolvedValueOnce({ testModules: [{ ok: () => false }], unhandledErrors: [] });
    await expect(runSharedVitest("/repo", phases, { cacheStore, fingerprints })).rejects.toThrow("failed");
    const second = contexts();
    await runSharedVitest("/repo", phases, { cacheStore, fingerprints });
    expect(second.execution.runTestSpecifications).toHaveBeenCalledExactlyOnceWith([rootFile, alphaFile, betaFile], false);
  });

  it("discovers actual ownership and queues all isolated files without changing workers", async () => {
    const { discovery, execution } = contexts();
    const environment = { VITEST: process.env.VITEST, NODE_ENV: process.env.NODE_ENV };
    await runSharedVitest("/repo", phases);
    expect(mocks.createVitest.mock.calls.map(call => call[1].config)).toEqual([
      "/repo/vitest.root.config.ts", "/repo/vitest.config.ts"
    ]);
    expect(execution.runTestSpecifications).toHaveBeenCalledExactlyOnceWith([rootFile, alphaFile, betaFile], false);
    expect(discovery.close).toHaveBeenCalledOnce();
    expect(execution.close).toHaveBeenCalledOnce();
    expect(execution.config.maxWorkers).toBe(2);
    expect(execution.config.isolate).toBe(true);
    expect({ VITEST: process.env.VITEST, NODE_ENV: process.env.NODE_ENV }).toEqual(environment);
  });

  it("does not discover root ownership when only workspace phases are selected", async () => {
    const { execution } = contexts();
    mocks.createVitest.mockReset().mockResolvedValueOnce(execution);
    await runSharedVitest("/repo", phases.filter(phase => phase.path !== null));
    expect(mocks.createVitest).toHaveBeenCalledTimes(1);
    expect(mocks.createVitest.mock.calls[0][1].config).toBe("/repo/vitest.config.ts");
    expect(execution.runTestSpecifications).toHaveBeenCalledExactlyOnceWith([alphaFile, betaFile], false);
  });

  it("restricts focused test files to the selected workspace's actual ownership", async () => {
    const { execution } = contexts();
    mocks.createVitest.mockReset().mockResolvedValueOnce(execution);
    const other = { moduleId: "/repo/packages/alpha/src/other.test.ts" };
    execution.globTestSpecifications.mockImplementation(async () => [alphaFile, other]);
    await runSharedVitest("/repo", [phases[1]], { testFiles: ["packages/alpha/src/unit.test.ts"] });
    expect(execution.runTestSpecifications).toHaveBeenCalledExactlyOnceWith([alphaFile], false);
  });

  it("rejects focused files outside selected ownership before running tests", async () => {
    const { execution } = contexts();
    mocks.createVitest.mockReset().mockResolvedValueOnce(execution);
    await expect(runSharedVitest("/repo", [phases[1]], { testFiles: ["packages/beta/src/unit.test.ts"] })).rejects.toThrow();
    expect(execution.runTestSpecifications).not.toHaveBeenCalled();
  });

  it("confines substring selector matches to their declared workspace", async () => {
    const { execution } = contexts();
    mocks.createVitest.mockReset().mockResolvedValueOnce(execution);
    const sibling = { moduleId: "/repo/packages/alpha-extra/src/unit.test.ts" };
    const files = [alphaFile, sibling];
    execution.globTestSpecifications.mockImplementation(async filters => filters === undefined ? [...files]
      : filters[0].startsWith("/repo/") ? files.filter(file => filters.includes(file.moduleId))
        : filters[0] === "packages/alpha" ? files : [sibling]);
    await runSharedVitest("/repo", [
      { ...phases[1], selectors: ["packages/alpha"] },
      { ...phases[1], name: "alpha-extra", path: "packages/alpha-extra", selectors: ["packages/alpha-extra"] }
    ]);
    expect(execution.runTestSpecifications).toHaveBeenCalledExactlyOnceWith(files, false);
  });

  it("waits for the complete queue before closing the runner", async () => {
    const { execution } = contexts();
    let finish!: () => void;
    execution.runTestSpecifications.mockImplementationOnce(() => new Promise(resolve => {
      finish = () => resolve({ testModules: [{ ok: () => true }], unhandledErrors: [] });
    }));
    const running = runSharedVitest("/repo", phases);
    await vi.waitFor(() => expect(execution.runTestSpecifications).toHaveBeenCalledOnce());
    expect(execution.close).not.toHaveBeenCalled();
    finish();
    await running;
    expect(execution.runTestSpecifications).toHaveBeenCalledOnce();
  });

  it("sets and restores the native Vitest TEST startup marker", async () => {
    const { discovery, execution } = contexts();
    const previous = process.env.TEST;
    process.env.TEST = "sentinel";
    mocks.createVitest.mockReset().mockImplementationOnce(async () => {
      expect(process.env.TEST).toBe("true");
      return discovery;
    }).mockResolvedValueOnce(execution);
    try {
      await runSharedVitest("/repo", phases);
      expect(process.env.TEST).toBe("sentinel");
    } finally {
      if (previous === undefined) delete process.env.TEST;
      else process.env.TEST = previous;
    }
  });

  it("rejects overlapping ownership before executing any tests", async () => {
    const { discovery, execution } = contexts();
    discovery.globTestSpecifications.mockResolvedValue([alphaFile]);
    await expect(runSharedVitest("/repo", phases)).rejects.toThrow("overlap");
    expect(execution.runTestSpecifications).not.toHaveBeenCalled();
    expect(execution.close).toHaveBeenCalledOnce();
  });

  it("rejects root files absent from the shared configuration", async () => {
    const { execution } = contexts();
    execution.globTestSpecifications.mockResolvedValue([alphaFile, betaFile]);
    await expect(runSharedVitest("/repo", phases)).rejects.toThrow("Root test file");
    expect(execution.runTestSpecifications).not.toHaveBeenCalled();
  });

  it("rejects an unexpected empty workspace and honors explicit passWithNoTests", async () => {
    const first = contexts();
    first.execution.globTestSpecifications.mockImplementation(async filters => filters === undefined ? [rootFile] : []);
    await expect(runSharedVitest("/repo", phases)).rejects.toThrow("No test files: alpha");
    const second = contexts();
    second.execution.globTestSpecifications.mockImplementation(async filters => filters === undefined ? [rootFile, alphaFile] : filters[0].startsWith("/repo/") ? [rootFile, alphaFile].filter(file => filters.includes(file.moduleId)) : filters[0] === "packages/alpha/src" ? [alphaFile] : []);
    await runSharedVitest("/repo", phases);
    expect(second.execution.runTestSpecifications).toHaveBeenCalledExactlyOnceWith([rootFile, alphaFile], false);
  });

  for (const failure of ["test", "unhandled"] as const) {
    it(`stops after a ${failure} failure and closes the runner`, async () => {
      const { execution } = contexts();
      execution.runTestSpecifications.mockResolvedValueOnce({
        testModules: [{ ok: () => failure !== "test" }],
        unhandledErrors: failure === "unhandled" ? [new Error("unhandled sentinel")] : []
      });
      await expect(runSharedVitest("/repo", phases)).rejects.toThrow("Shared unit tests failed");
      expect(execution.runTestSpecifications).toHaveBeenCalledOnce();
      expect(execution.close).toHaveBeenCalledOnce();
    });
  }

  it("preserves discovery and cleanup failures without retrying cleanup", async () => {
    const { discovery, execution } = contexts();
    const primary = new Error("discovery failed");
    const cleanup = new Error("close failed");
    discovery.globTestSpecifications.mockRejectedValueOnce(primary);
    discovery.close.mockRejectedValueOnce(cleanup);
    await expect(runSharedVitest("/repo", phases)).rejects.toMatchObject({ errors: [primary, cleanup] });
    expect(discovery.close).toHaveBeenCalledOnce();
    expect(execution.standalone).not.toHaveBeenCalled();
  });

  it("refuses disabled per-file isolation", async () => {
    const { execution } = contexts();
    execution.config.isolate = false;
    await expect(runSharedVitest("/repo", phases)).rejects.toThrow("isolation");
    expect(execution.runTestSpecifications).not.toHaveBeenCalled();
  });

  it("prints the complete queue summary and retains failure and interruption reports", async () => {
    const { execution } = contexts();
    await runSharedVitest("/repo", phases);
    const reporter = mocks.createVitest.mock.calls[1][1].reporters[0];
    reporter.ctx = execution;
    const specifications = [rootFile, alphaFile, betaFile];
    reporter.onTestRunStart(specifications);
    expect(mocks.reportStarted).toHaveBeenCalledExactlyOnceWith(specifications);
    for (const reason of ["passed", "failed", "interrupted"]) {
      const modules = [{ state: () => reason }];
      reporter.onTestRunEnd(modules, [], reason);
      expect(mocks.reportFinished).toHaveBeenLastCalledWith(modules, [], reason);
    }
    expect(mocks.reportFinished).toHaveBeenCalledTimes(3);
  });

  it("native reporter retains normal module reports and final summary with immediate errors", async () => {
    const { default: ImmediateReporter } = await import("./vitest-immediate-reporter.mjs");
    const reporter = new ImmediateReporter();
    const logger = { error: vi.fn(), printError: vi.fn() };
    reporter.ctx = { logger };
    expect(mocks.reporterOptions).toHaveBeenCalledWith({});
    for (const state of ["passed", "skipped", "pending", "queued"]) {
      const module = { state: () => state };
      reporter.printTestModule(module);
      expect(mocks.reportModule).toHaveBeenLastCalledWith(module);
    }
    const error = { message: "native failure", stack: "exact stack" };
    const project = { name: "native" };
    const module = { type: "module", relativeModuleId: "native.test.ts", project,
      state: () => "failed", errors: () => [error],
      children: { allSuites: () => [], allTests: () => [] } };
    reporter.onTestModuleEnd(module);
    expect(logger.printError).toHaveBeenCalledExactlyOnceWith(error, { project });
    expect(mocks.reportFinished).not.toHaveBeenCalled();
    reporter.onTestRunEnd([module], [], "failed");
    expect(mocks.reportFinished).toHaveBeenCalledExactlyOnceWith([module], [], "failed");
  });

  it("omits per-case progress and successful module output while retaining failed modules", async () => {
    contexts();
    await runSharedVitest("/repo", phases);
    const reporter = mocks.createVitest.mock.calls[1][1].reporters[0];
    expect(mocks.reporterOptions).toHaveBeenCalledWith({ summary: false });
    for (const state of ["passed", "skipped", "pending", "queued"]) {
      reporter.printTestModule({ state: () => state });
    }
    expect(mocks.reportModule).not.toHaveBeenCalled();
    const failed = { state: () => "failed" };
    reporter.printTestModule(failed);
    expect(mocks.reportModule).toHaveBeenCalledExactlyOnceWith(failed);
  });

  for (const kind of ["test", "suite", "module"]) it(`prints ${kind} failure details before the remaining queue finishes`, async () => {
    const { execution } = contexts();
    const error = { message: "failure sentinel", stack: "exact stack", diff: "expected versus actual" };
    const project = { name: "alpha" };
    const logger = { error: vi.fn(), printError: vi.fn() };
    const entity = {
      type: kind, fullName: "nested > failure", project,
      result: () => ({ state: "failed", errors: [error] }), errors: () => [error]
    };
    const module = {
      type: "module", relativeModuleId: "alpha.test.ts", project,
      state: () => "failed", errors: () => kind === "module" ? [error] : [],
      children: {
        allSuites: () => kind === "suite" ? [entity] : [],
        allTests: () => kind === "test" ? [entity] : []
      }
    };
    let finish!: () => void;
    execution.runTestSpecifications.mockImplementationOnce(() => new Promise(resolve => {
      finish = () => resolve({ testModules: [{ ok: () => true }], unhandledErrors: [] });
    }));
    const running = runSharedVitest("/repo", phases);
    try {
      await vi.waitFor(() => expect(execution.runTestSpecifications).toHaveBeenCalledOnce());
      const reporter = mocks.createVitest.mock.calls[1][1].reporters[0];
      reporter.ctx = { ...execution, logger };
      reporter.onTestModuleEnd(module);
      expect(mocks.reportModule).toHaveBeenCalledExactlyOnceWith(module);
      expect(logger.error).toHaveBeenCalledExactlyOnceWith(kind === "module"
        ? "FAIL alpha.test.ts" : "FAIL alpha.test.ts > nested > failure");
      expect(logger.printError).toHaveBeenCalledExactlyOnceWith(error, { project });
      expect(execution.close).not.toHaveBeenCalled();
      expect(mocks.reportFinished).not.toHaveBeenCalled();
    } finally {
      finish();
      await running;
    }
  });

  it("identifies every nonempty workspace before scheduling the queue", async () => {
    const { execution } = contexts();
    const output = vi.spyOn(console, "log").mockImplementation(() => undefined);
    try {
      execution.runTestSpecifications.mockImplementation(async () => {
        expect(output.mock.calls).toEqual(phases.map(phase => [`Unit workspace ${phase.name}: running 1 files`]));
        return { testModules: [{ ok: () => true }], unhandledErrors: [] };
      });
      await runSharedVitest("/repo", phases);
      expect(output).toHaveBeenCalledTimes(3);
    } finally {
      output.mockRestore();
    }
  });

  it("retains snapshot notices in the single queue report", async () => {
    const { execution } = contexts();
    await runSharedVitest("/repo", phases);
    const reporter = mocks.createVitest.mock.calls[1][1].reporters[0];
    reporter.ctx = execution;
    for (const summary of [
      { added: 1 }, { unmatched: 1 }, { updated: 1 }, { filesRemoved: 1 },
      { unchecked: 1 }, { filesRemovedList: ["obsolete.snap"] }
    ]) {
      mocks.reportFinished.mockClear();
      execution.snapshot.summary = summary;
      const modules = [{ state: () => "passed" }];
      reporter.onTestRunEnd(modules, [], "passed");
      expect(mocks.reportFinished).toHaveBeenCalledOnce();
      expect(mocks.reportFinished).toHaveBeenCalledWith(modules, [], "passed");
    }
  });
  it("caches individual root and workspace test files via rootBase and sourceFingerprints so editing one test file only reruns that file", async () => {
    const { fileSystem } = fixture();
    fileSystem.mkdirSync("/repo/src", { recursive: true });
    fileSystem.writeFileSync("/repo/src/root.test.ts", "export const r = 1;");
    fileSystem.writeFileSync("/repo/packages/alpha/src/unit.test.ts", "export const a1 = 1;");
    fileSystem.writeFileSync("/repo/packages/alpha/src/second.test.ts", "export const a2 = 1;");
    const alphaSecondFile = { moduleId: "/repo/packages/alpha/src/second.test.ts" };
    const allFiles = [rootFile, alphaFile, alphaSecondFile, betaFile];
    const globImpl = async (filters?: string[]) =>
      filters === undefined ? [...allFiles]
        : filters[0].startsWith("/repo/") ? allFiles.filter(f => filters.includes(f.moduleId))
          : filters[0] === "packages/alpha/src" ? [alphaFile, alphaSecondFile] : [betaFile];
    const cacheStore = createCheckCache({ directory: "/cache", fileSystem });
    const fingerprints = Object.assign(new Map([["alpha", "a".repeat(64)], ["beta", "b".repeat(64)]]), {
      rootBase: "r".repeat(64),
      sourceFingerprints: new Map([["alpha", "s".repeat(64)], ["beta", "t".repeat(64)]])
    });

    const first = contexts();
    first.execution.globTestSpecifications.mockImplementation(globImpl);
    first.execution.runTestSpecifications.mockResolvedValueOnce({
      testModules: allFiles.map(f => ({ ...f, ok: () => true })),
      unhandledErrors: []
    });
    await runSharedVitest("/repo", phases, { cacheStore, fingerprints, fileSystem });

    const second = contexts();
    second.execution.globTestSpecifications.mockImplementation(globImpl);
    await runSharedVitest("/repo", phases, { cacheStore, fingerprints, fileSystem });
    expect(second.execution.runTestSpecifications).not.toHaveBeenCalled();

    fileSystem.writeFileSync("/repo/packages/alpha/src/second.test.ts", "export const a2 = 2;");
    const updatedFingerprints = Object.assign(new Map([["alpha", "c".repeat(64)], ["beta", "b".repeat(64)]]), {
      rootBase: "r".repeat(64),
      sourceFingerprints: new Map([["alpha", "s".repeat(64)], ["beta", "t".repeat(64)]])
    });
    const third = contexts();
    third.execution.globTestSpecifications.mockImplementation(globImpl);
    third.execution.runTestSpecifications.mockResolvedValueOnce({
      testModules: [{ ...alphaSecondFile, ok: () => true }],
      unhandledErrors: []
    });
    await runSharedVitest("/repo", phases, { cacheStore, fingerprints: updatedFingerprints, fileSystem });
    expect(third.execution.runTestSpecifications).toHaveBeenCalledExactlyOnceWith([alphaSecondFile], false);
  });

  it("prewarms uncached node --import tsx --test workspaces in a single serial --experimental-test-isolation=none batch", () => {
    const fileSystem = createFsFromVolume(Volume.fromJSON({
    "/repo/package.json": JSON.stringify({ workspaces: ["packages/*"] }),
      "/repo/packages/one/package.json": JSON.stringify({ name: "one", scripts: { "test:unit": "node --import tsx --test src/*.test.ts" } }),
      "/repo/packages/one/src/a.test.ts": "export {};",
      "/repo/packages/two/package.json": JSON.stringify({ name: "two", scripts: { "test:unit": "node --import tsx --test src/*.test.ts" } }),
      "/repo/packages/two/src/b.test.ts": "export {};"
    })) as unknown as typeof import("node:fs");
    const cacheStore = createCheckCache({ directory: "/cache", fileSystem });
    const fingerprints = new Map([["one", "1".repeat(64)], ["two", "2".repeat(64)]]);
    const plan = {
      root: "/repo",
      testArguments: [],
      configuration: { tasks: { "test:unit": {} } },
      testStages: [
        { id: "one#test:unit", name: "one", path: "packages/one", event: "test:unit" },
        { id: "two#test:unit", name: "two", path: "packages/two", event: "test:unit" }
      ]
    };
    const spawn = vi.fn(() => ({ status: 0, signal: null }));
    const summary = prewarmNativeNodeTestWorkspaces("/repo", plan, { cacheStore, fingerprints, spawn, fileSystem });
    expect(summary).toMatchObject({ prewarmedWorkspaces: 2, batches: 1 });
    expect(spawn).toHaveBeenCalledOnce();
    expect(spawn.mock.calls[0][1]).toEqual([
      "--import", "tsx", "--test", "--test-concurrency=1", "--experimental-test-isolation=none",
      "packages/one/src/a.test.ts", "packages/two/src/b.test.ts"
    ]);
  });
});
