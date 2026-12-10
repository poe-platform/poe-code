import { createFsFromVolume, Volume } from "memfs";
import { describe, expect, it } from "vitest";
import { createWorkspaceBuildPlan, matchesWorkspaceRange } from "./build-workspaces.mjs";

describe("published workspace dependencies", () => {
  it("does not treat an npm alias as a local build dependency", () => {
    expect(matchesWorkspaceRange("npm:@poe-platform/safe-bash-mime-engine@0.0.1", "0.0.1")).toBe(false);
  });

  it("keeps the installed registry dependency outside the consumer build closure", () => {
    const fs = createFsFromVolume(Volume.fromJSON({
      "/repo/package.json": JSON.stringify({ name: "root", workspaces: ["packages/*"] }),
      "/repo/turbo.json": JSON.stringify({ tasks: { build: { dependsOn: ["^build"] } } }),
      "/repo/packages/engine/package.json": JSON.stringify({ name: "engine", version: "0.0.1", scripts: { build: "tsc" } }),
      "/repo/packages/consumer/package.json": JSON.stringify({ name: "consumer", version: "0.0.1", scripts: { build: "tsc" },
        dependencies: { engine: "npm:@poe-platform/engine@0.0.1" } })
    }));
    expect(createWorkspaceBuildPlan("/repo", fs).edges).toEqual([]);
  });

  it("does not pull undeclared workspaces into an isolated alias consumer build", () => {
    const fs = createFsFromVolume(Volume.fromJSON({
      "/repo/package.json": JSON.stringify({ name: "root", workspaces: ["packages/consumer"] }),
      "/repo/turbo.json": JSON.stringify({ tasks: { build: { dependsOn: ["^build"] } } }),
      "/repo/packages/engine/package.json": JSON.stringify({ name: "engine", version: "0.0.1", scripts: { build: "tsc" } }),
      "/repo/packages/consumer/package.json": JSON.stringify({ name: "consumer", version: "0.0.1", scripts: { build: "tsc" },
        dependencies: { engine: "npm:@poe-platform/engine@0.0.1" } })
    }));
    fs.mkdirSync("/repo/node_modules");
    fs.symlinkSync("/repo/packages/engine", "/repo/node_modules/engine");
    const plan = createWorkspaceBuildPlan("/repo", fs);
    expect(plan.edges).toEqual([]);
    expect(plan.stages.map(({ name }) => name)).toEqual(["consumer"]);
  });
});
