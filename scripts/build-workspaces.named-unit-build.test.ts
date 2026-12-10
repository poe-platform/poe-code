import { createFsFromVolume, Volume } from "memfs";
import { expect, it } from "vitest";
import { createWorkspaceTestPlan } from "./build-workspaces.mjs";

function fixture(dependency = "native#build") {
  return createFsFromVolume(Volume.fromJSON({
    "/repo/package.json": JSON.stringify({ name: "root", workspaces: ["packages/*"], scripts: { "test:unit": "test" } }),
    "/repo/turbo.json": JSON.stringify({ tasks: { build: { dependsOn: ["^build"] }, "consumer#test:unit": { dependsOn: [dependency] } } }),
    "/repo/packages/consumer/package.json": JSON.stringify({ name: "consumer", scripts: { "test:unit": "test" }, dependencies: { native: "*", other: "*" } }),
    "/repo/packages/native/package.json": JSON.stringify({ name: "native", scripts: { build: "build" }, dependencies: { helper: "*" } }),
    "/repo/packages/helper/package.json": JSON.stringify({ name: "helper", scripts: { build: "build" } }),
    "/repo/packages/other/package.json": JSON.stringify({ name: "other", scripts: { build: "build", "test:unit": "test" } })
  }));
}

it("prepares only the named unit prerequisite and its transitive build closure", () => {
  const fileSystem = fixture();
  const plan = createWorkspaceTestPlan("/repo", { fileSystem, workspaces: ["consumer"] });
  expect(plan.buildStages.map(stage => stage.name)).toEqual(["helper", "native"]);
  expect(plan.testStages.map(stage => stage.name)).toEqual(["consumer"]);
  expect(createWorkspaceTestPlan("/repo", { fileSystem, workspaces: ["other"] }).buildStages).toEqual([]);
});

it.each(["missing#build", "native#lint", "#build"])("rejects invalid named unit prerequisite %s", dependency => {
  expect(() => createWorkspaceTestPlan("/repo", { fileSystem: fixture(dependency) })).toThrow("Unsupported unit dependencies");
});
