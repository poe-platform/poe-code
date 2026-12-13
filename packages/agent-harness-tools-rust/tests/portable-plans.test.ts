import { expect, it, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-platform/safe-fs/fs/memory";
import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-platform/safe-fs/runtime-core";
import { archivePlan, discoverPlans, openPlanList } from "../dist/plans.js";
import { openTaskList } from "../dist/tasks/index.js";
import { streamLogFile, waitForExit } from "../dist/log-stream.js";

it("discovers and archives Unicode plans through a portable filesystem", async () => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await mkdirFusePath(fs, "/repo/plans", { recursive: true });
  await writeFuseFile(fs, "/repo/plans/portable.md", new TextEncoder().encode("---\nname: café 😀\nreadiness: ready\n---\nUnicode body\n"));
  const options = { cwd: "/repo", homeDir: "/home/test", planDirectory: "plans", fs };
  expect(await discoverPlans(options)).toMatchObject([{ id: "portable", name: "café 😀" }]);
  const tasks = await openPlanList(options);
  onTestFinished(() => tasks.close());
  expect((await tasks.list("plans").get("portable")).description).toContain("Unicode body");
  const archived = await archivePlan({ ...options, id: "portable" });
  expect(new TextDecoder().decode(await readFuseFile(fs, archived))).toContain("café 😀");
  expect(await discoverPlans(options)).toEqual([]);
});

it.each(["markdown-dir", "yaml-file"] as const)("manages %s tasks with portable byte reads and writes", async type => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const tasks = await openTaskList({ type, path: type === "yaml-file" ? "/tasks.yaml" : "/tasks", create: true, fs });
  onTestFinished(() => tasks.close());
  const list = tasks.list("work");
  await list.create({ id: "portable", name: "café 😀", description: "Unicode body" });
  expect(await tasks.allTasks()).toMatchObject([{ id: "portable", name: "café 😀" }]);
  await list.delete("portable");
  expect(await tasks.allTasks()).toEqual([]);
});

it("reads Unicode job logs and exit status from a portable filesystem", async () => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await mkdirFusePath(fs, "/tmp/poe-jobs", { recursive: true });
  await writeFuseFile(fs, "/tmp/poe-jobs/portable.log", new TextEncoder().encode("café 😀\n"));
  await writeFuseFile(fs, "/tmp/poe-jobs/portable.exit", new TextEncoder().encode("7"));
  const chunks = [];
  for await (const chunk of streamLogFile({ fs }, "portable", { follow: false })) chunks.push(chunk);
  expect(chunks).toEqual([{ byteOffset: 0, data: "café 😀\n" }]);
  expect(await waitForExit({ fs }, "portable")).toEqual({ exitCode: 7 });
});
