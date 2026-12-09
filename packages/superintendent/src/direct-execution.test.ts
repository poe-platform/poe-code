import { expect, it } from "vitest";
import { createFs } from "../testing/filesystem.js";
import { symlinkFusePath } from "@poe-code/safe-fs/runtime-core";
import { isDirectExecution } from "./direct-execution.js";

it("resolves a direct entrypoint through its supplied filesystem", async () => {
  const fs = await createFs({ "/repo/my cli.js": "" });
  await symlinkFusePath(fs, "/repo/my cli.js", "/repo/cli");
  expect(await isDirectExecution("file:///repo/my%20cli.js", ["node", "/repo/cli"], fs)).toBe(true);
  expect(await isDirectExecution("https://example.com/cli", ["node", "/repo/cli"], fs)).toBe(false);
  expect(await isDirectExecution("file:///repo/missing.js", ["node", "/repo/cli"], fs)).toBe(false);
});
