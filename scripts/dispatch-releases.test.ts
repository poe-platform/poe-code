import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  execFileSync: vi.fn(),
  readdirSync: vi.fn(),
  appendFileSync: vi.fn()
}));
vi.mock("node:child_process", () => ({ execFileSync: mocks.execFileSync }));
vi.mock("node:fs", () => ({
  default: { readdirSync: mocks.readdirSync, appendFileSync: mocks.appendFileSync }
}));

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  vi.stubEnv("GITHUB_REPOSITORY", "poe-platform/poe-code");
  vi.stubEnv("GITHUB_STEP_SUMMARY", "summary");
  mocks.readdirSync.mockReturnValue(["release.yml", "release-github-safe-bash.yml", "release-toolcraft.yml", "release-terminal-pilot.yml", "release-validation.yml"]);
});
afterEach(() => vi.unstubAllEnvs());

async function dispatch(trailers: string) {
  mocks.execFileSync.mockImplementation((command: string, args: string[]) => {
    if (command === "git") return args[0] === "log" ? "release commit" : trailers;
    return "";
  });
  await import("./dispatch-releases.mjs");
}
function requests() {
  return mocks.execFileSync.mock.calls.filter(([command]) => command === "gh").map(([, args]) => args);
}

describe("release dispatch", () => {
  it.each(["release-github-safe-bash.yml", "release-toolcraft.yml", "release-terminal-pilot.yml"])("preserves ordinary %s dispatches", async (workflow) => {
    await dispatch(`Release: ${workflow}\n`);
    expect(requests()).toEqual([
      ["workflow", "run", workflow, "--ref", "main", "--repo", "poe-platform/poe-code"]
    ]);
  });

  it("passes a target major only to selected workflows that support it", async () => {
    await dispatch("Release: release.yml\nRelease: release-github-safe-bash.yml\nRelease: release-toolcraft.yml\nRelease: release-terminal-pilot.yml\nRelease-Major: 1\n");
    expect(requests()).toEqual([
      ["workflow", "run", "release.yml", "--ref", "main", "--repo", "poe-platform/poe-code"],
      ["workflow", "run", "release-github-safe-bash.yml", "--ref", "main", "--repo", "poe-platform/poe-code"],
      ["workflow", "run", "release-toolcraft.yml", "--ref", "main", "--repo", "poe-platform/poe-code", "--field", "major=1"],
      ["workflow", "run", "release-terminal-pilot.yml", "--ref", "main", "--repo", "poe-platform/poe-code", "--field", "major=1"]
    ]);
  });

  it.each(["release-toolcraft.yml", "release-terminal-pilot.yml"])("allows a %s major without a safe-package dispatch", async (workflow) => {
    await dispatch(`Release: ${workflow}\nRelease-Major: 1\n`);
    expect(requests()).toEqual([
      ["workflow", "run", workflow, "--ref", "main", "--repo", "poe-platform/poe-code", "--field", "major=1"]
    ]);
  });

  it("deduplicates identical major requests", async () => {
    await dispatch("Release: release-toolcraft.yml\nRelease-Major: 1\nRelease-Major: 1\n");
    expect(requests()).toHaveLength(1);
    expect(requests()[0]).toContain("major=1");
  });

  it("rejects conflicting major requests before dispatch", async () => {
    await expect(dispatch("Release: release-toolcraft.yml\nRelease-Major: 1\nRelease-Major: 2\n")).rejects.toThrow("Conflicting");
    expect(requests()).toEqual([]);
  });

  it.each(["", "01", "-1", "1.0.0", "major", "1;echo wrong"])(
    "rejects invalid major %s before dispatch", async (major) => {
      await expect(dispatch(`Release: release-toolcraft.yml\nRelease-Major: ${major}\n`)).rejects.toThrow("Invalid Release-Major");
      expect(requests()).toEqual([]);
    }
  );

  it("rejects a major request without a supported release", async () => {
    await expect(dispatch("Release: release.yml\nRelease-Major: 1\n")).rejects.toThrow("Release-Major requires");
    expect(requests()).toEqual([]);
  });

  it("validates all workflows before dispatching any", async () => {
    await expect(dispatch("Release: release-toolcraft.yml\nRelease: unknown.yml\nRelease-Major: 1\n")).rejects.toThrow("Unknown release workflow");
    expect(requests()).toEqual([]);
  });
});
