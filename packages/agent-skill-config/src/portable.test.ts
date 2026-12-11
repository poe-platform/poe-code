import { mkdirFusePath, writeFuseFile, readFuseFile, statFusePath } from "@poe-platform/safe-fs/core";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { expect, it, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-platform/safe-fs/fs/memory";

it("bridges and cleans skills in a Worker bundle with isolated filesystem ownership", async () => {
  const bundle = await build({
    entryPoints: [fileURLToPath(new URL("./index.ts", import.meta.url))],
    bundle: true,
    write: false,
    platform: "browser",
    conditions: ["workerd"],
    format: "iife",
    globalName: "skills",
    logLevel: "silent"
  });
  const runtime = new Function(`${bundle.outputFiles[0].text}; return skills;`)();
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await mkdirFusePath(fs, "/repo/.poe-code/skills/demo", { recursive: true });
  await mkdirFusePath(fs, "/repo/.git/info", { recursive: true });
  await writeFuseFile(
    fs,
    "/repo/.poe-code/skills/demo/SKILL.md",
    new TextEncoder().encode("# Café")
  );
  const options = { fs, cwd: "/repo", homeDir: "/home/user" };
  await Promise.all([
    runtime.appendExcludeBlockAsync(options, "a", ["a"]),
    runtime.appendExcludeBlockAsync(options, "b", ["b"])
  ]);
  const excludes = new TextDecoder().decode(await readFuseFile(fs, "/repo/.git/info/exclude"));
  expect(excludes).toContain("\na\n");
  expect(excludes).toContain("\nb\n");
  await Promise.all([
    runtime.removeExcludeBlockAsync(options, "a"),
    runtime.removeExcludeBlockAsync(options, "b")
  ]);
  const first = await runtime.bridgeActiveSkillsAsync("codex", ["demo"], "same", options);
  const second = await runtime.bridgeActiveSkillsAsync("codex", ["demo"], "same", options);
  expect(
    new TextDecoder().decode(await readFuseFile(fs, "/repo/.codex/skills/demo/SKILL.md"))
  ).toBe("# Café");
  await runtime.cleanupBridgedSkillsAsync(first, options);
  expect((await statFusePath(fs, "/repo/.codex/skills/demo")).type).toBe("directory");
  await runtime.cleanupBridgedSkillsAsync(JSON.parse(JSON.stringify(second)), options);
  await runtime.cleanupBridgedSkillsAsync(second, options);
  await expect(statFusePath(fs, "/repo/.codex/skills/demo")).rejects.toThrow();
  expect(new TextDecoder().decode(await readFuseFile(fs, "/repo/.git/info/exclude"))).toBe("");
});
