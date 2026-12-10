import { beforeEach, describe, expect, it } from "vitest";
import { createMemFs } from "../testing/filesystem.js";
import { parseRunner } from "@poe-code/poe-code-config/runtime";
import { registerExecutionEnvFactory } from "./execution-env.js";
import { applyRuntimeOverrides, resolvePoeCommandExecution } from "./poe-command-execution.js";

beforeEach(() => {
  registerExecutionEnvFactory({
    type: "host",
    supportsDetach: false,
    supportsWorkspaceTransfer: false,
    async open() {
      throw new Error("not opened");
    },
    async attach() {
      throw new Error("not attached");
    }
  });
});

describe("host command execution", () => {
  it("resolves inline host execution", async () => {
    const fs = await createMemFs();
    try {
      const resolved = await resolvePoeCommandExecution({
        cwd: "/repo",
        env: {},
        argv: ["hi"],
        tool: "test",
        context: { homeDir: "/home", fs }
      });
      expect(resolved.factory.type).toBe("host");
      expect(resolved.openSpec.runtime).toEqual({ type: "host" });
      expect(resolved.detach).toBe(false);
    } finally {
      await fs.destroy();
    }
  });
  it.each([
    [{ detach: true }, "cannot detach"],
    [{ runnerSync: "none" as const }, "has no transferable workspace"]
  ])("rejects unavailable host capabilities %j", async (runtime, message) => {
    const fs = await createMemFs();
    try {
      await expect(
        resolvePoeCommandExecution({
          cwd: "/repo",
          env: {},
          argv: [],
          tool: "test",
          runtime,
          context: { homeDir: "/home", fs }
        })
      ).rejects.toThrow(message);
    } finally {
      await fs.destroy();
    }
  });
  it("applies runner overrides without container settings", () => {
    const config = { runtime: { type: "host" as const }, runner: parseRunner(undefined) };
    expect(
      applyRuntimeOverrides(config, { runtime: "host", detach: true, runnerSync: "none" })
    ).toEqual({
      runtime: { type: "host" },
      runner: { ...config.runner, detach: true, sync: "none" }
    });
  });
  it("rejects removed runtimes supplied by JavaScript callers", () => {
    const config = { runtime: { type: "host" as const }, runner: parseRunner(undefined) };
    expect(() => applyRuntimeOverrides(config, { runtime: "docker" } as never)).toThrow(
      'runtime.type: expected "host".'
    );
  });
  it("ignores inherited raw config when applying overrides", () => {
    const config = Object.assign(Object.create({ rawScope: { type: "docker" } }), {
      runtime: { type: "host" },
      runner: parseRunner(undefined)
    });
    expect(applyRuntimeOverrides(config, { runtime: "host" }).runtime).toEqual({ type: "host" });
  });
});
