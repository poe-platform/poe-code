import { createFs, readText } from "../../../packages/config-mutations/testing/native.js";
import { mkdirFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { ensureIsolatedConfigForService } from "./ensure-isolated-config.js";
import { createCliContainer } from "../container.js";
import type { FuseFileSystem } from "@poe-code/safe-fs/contracts";
import type { CommandFlags } from "./shared.js";
import { saveConfiguredService } from "../../services/config.js";
import { parseToml } from "@poe-code/config-mutations/testing";

const cwd = "/repo";
const homeDir = "/home/test";

const defaultFlags: CommandFlags = { dryRun: false, assumeYes: true, verbose: false };

async function createMemFs(): Promise<FuseFileSystem> {
  const fs = await createFs({}, homeDir);
  await mkdirFusePath(fs, homeDir, { recursive: true });
  return fs;
}

function createContainer(fs: FuseFileSystem) {
  return createCliContainer({
    fs,
    prompts: vi.fn().mockResolvedValue({}),
    env: { cwd, homeDir },
    logger: () => {},
    commandRunner: vi.fn(async () => ({ stdout: "", stderr: "", exitCode: 0 }))
  });
}

describe("ensureIsolatedConfigForService — provider resolution", () => {
  let fs: FuseFileSystem;

  beforeEach(async () => {
    fs = await createMemFs();
  });

  it("uses the provider from services.json when the service is configured", async () => {
    const container = createContainer(fs);
    vi.spyOn(container.options, "resolveApiKey").mockResolvedValue("sk-test");
    vi.spyOn(container.options, "resolveModel").mockImplementation(
      async ({ defaultValue }) => defaultValue
    );
    vi.spyOn(container.options, "resolveReasoning").mockImplementation(
      async ({ defaultValue }) => defaultValue
    );

    await saveConfiguredService({
      fs,
      filePath: container.env.configPath,
      service: "codex",
      metadata: { files: [], provider: "poe" }
    });

    const adapter = container.registry.require("codex");
    await ensureIsolatedConfigForService({
      container,
      adapter,
      service: "codex",
      flags: defaultFlags
    });

    await expect(
      statFusePath(fs, `${homeDir}/.poe-code/codex/config.toml`)
    ).resolves.toBeTruthy();
  });

  it("falls back to the single registered provider when service not in services.json", async () => {
    const container = createContainer(fs);
    vi.spyOn(container.providerRegistry, "forAgent").mockReturnValue([
      container.providerRegistry.get("poe")!
    ]);
    vi.spyOn(container.options, "resolveApiKey").mockResolvedValue("sk-test");
    vi.spyOn(container.options, "resolveModel").mockImplementation(
      async ({ defaultValue }) => defaultValue
    );
    vi.spyOn(container.options, "resolveReasoning").mockImplementation(
      async ({ defaultValue }) => defaultValue
    );

    const adapter = container.registry.require("codex");
    await ensureIsolatedConfigForService({
      container,
      adapter,
      service: "codex",
      flags: defaultFlags
    });

    await expect(
      statFusePath(fs, `${homeDir}/.poe-code/codex/config.toml`)
    ).resolves.toBeTruthy();
  });

  it("skips config creation when no provider can be resolved", async () => {
    const container = createContainer(fs);
    vi.spyOn(container.providerRegistry, "forAgent").mockReturnValue([]);

    const adapter = container.registry.require("codex");
    await ensureIsolatedConfigForService({
      container,
      adapter,
      service: "codex",
      flags: defaultFlags
    });

    await expect(
      statFusePath(fs, `${homeDir}/.poe-code/codex/config.toml`)
    ).rejects.toBeTruthy();
  });

  it("skips when isolated config already exists and refresh is not requested", async () => {
    const container = createContainer(fs);
    const resolveApiKey = vi.spyOn(container.options, "resolveApiKey").mockResolvedValue("sk-test");

    const configPath = `${homeDir}/.poe-code/codex/config.toml`;
    await mkdirFusePath(fs, `${homeDir}/.poe-code/codex`, { recursive: true });
    await writeFuseFile(fs, configPath, new TextEncoder().encode("[config]\n"));

    const adapter = container.registry.require("codex");
    await ensureIsolatedConfigForService({
      container,
      adapter,
      service: "codex",
      flags: defaultFlags
    });

    expect(resolveApiKey).not.toHaveBeenCalled();
  });

  it("does not backfill legacy service metadata during dry-run previews", async () => {
    const container = createContainer(fs);
    const legacyConfig = JSON.stringify({ configured_services: { codex: { files: [] } } });
    await mkdirFusePath(fs, `${homeDir}/.poe-code`, { recursive: true });
    await writeFuseFile(fs, container.env.configPath, new TextEncoder().encode(legacyConfig));

    const adapter = container.registry.require("codex");
    await ensureIsolatedConfigForService({
      container,
      adapter,
      service: "codex",
      flags: { ...defaultFlags, dryRun: true },
      refresh: true
    });

    await expect(readText(fs, container.env.configPath)).resolves.toBe(legacyConfig);
  });

  it("recreates missing isolated codex config without applying stored model metadata", async () => {
    const container = createContainer(fs);
    vi.spyOn(container.options, "resolveApiKey").mockResolvedValue("sk-test");
    vi.spyOn(container.options, "resolveModel").mockImplementation(async ({ value, defaultValue }) => value ?? defaultValue);
    vi.spyOn(container.options, "resolveReasoning").mockImplementation(async ({ value, defaultValue }) => value ?? defaultValue);

    await saveConfiguredService({
      fs,
      filePath: container.env.configPath,
      service: "codex",
      metadata: {
        files: [],
        provider: "poe",
        model: "configured-codex",
        reasoningEffort: "high"
      }
    });

    await ensureIsolatedConfigForService({
      container,
      adapter: container.registry.require("codex"),
      service: "codex",
      flags: defaultFlags
    });

    const document = parseToml(await readText(fs, `${homeDir}/.poe-code/codex/config.toml`));
    expect(document.model).toBeUndefined();
    expect(document.model_reasoning_effort).toBe("high");
  });
});
