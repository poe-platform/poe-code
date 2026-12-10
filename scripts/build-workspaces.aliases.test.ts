import { createFsFromVolume, Volume } from "memfs";
import { expect, it } from "vitest";
import { createWorkspaceBuildPlan, createWorkspaceTestPlan } from "./build-workspaces.mjs";

for (const installation of ["root link", "nested link", "intermediate link", "different workspace", "published", "nested published", "missing"] as const) {
  it(`plans npm aliases using the installed dependency: ${installation}`, () => {
    const fileSystem = createFsFromVolume(Volume.fromJSON({
      "/repo/package.json": JSON.stringify({ name: "root", workspaces: ["packages/*"], scripts: { "test:unit": "test" } }),
      "/repo/turbo.json": JSON.stringify({ tasks: { build: { dependsOn: ["^build"] }, "consumer#test:unit": { dependsOn: ["^build"] } } }),
      "/repo/packages/consumer/package.json": JSON.stringify({ name: "consumer", scripts: { build: "build", "test:unit": "test" }, dependencies: { engine: "npm:@published/engine@1.0.0" } }),
      "/repo/packages/engine/package.json": JSON.stringify({ name: "engine", version: "0.0.1", scripts: { build: "build" }, dependencies: { helper: "*" } }),
      "/repo/packages/helper/package.json": JSON.stringify({ name: "helper", scripts: { build: "build" } })
    }));
    if (installation !== "missing") {
      fileSystem.mkdirSync("/repo/node_modules", { recursive: true });
      if (installation === "published") fileSystem.mkdirSync("/repo/node_modules/engine");
      else if (installation === "different workspace") fileSystem.symlinkSync("/repo/packages/helper", "/repo/node_modules/engine");
      else if (installation === "intermediate link") {
        fileSystem.mkdirSync("/repo/packages/node_modules", { recursive: true });
        fileSystem.symlinkSync("/repo/packages/engine", "/repo/packages/node_modules/engine");
      } else fileSystem.symlinkSync("/repo/packages/engine", "/repo/node_modules/engine");
      if (installation.startsWith("nested")) {
        fileSystem.mkdirSync("/repo/packages/consumer/node_modules", { recursive: true });
        if (installation === "nested link") fileSystem.symlinkSync("/repo/packages/engine", "/repo/packages/consumer/node_modules/engine");
        else fileSystem.mkdirSync("/repo/packages/consumer/node_modules/engine");
      }
    }
    const local = installation === "root link" || installation === "nested link" || installation === "intermediate link";
    const plan = createWorkspaceBuildPlan("/repo", fileSystem);
    expect(plan.edges.filter(edge => edge.from === "consumer")).toEqual(local ? [{ from: "consumer", to: "engine" }] : []);
    const tests = createWorkspaceTestPlan("/repo", { fileSystem, workspaces: ["consumer"] });
    expect(tests.buildStages.map(stage => stage.name)).toEqual(local ? ["helper", "engine"] : []);
  });
}
