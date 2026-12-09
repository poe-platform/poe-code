import {
  mkdirFusePath,
  symlinkFusePath,
  statFusePath,
  writeFuseFile,
  readFuseFile
} from "@poe-code/safe-fs/runtime-core";
import { describe, it, expect, beforeEach } from "vitest";
import { createFs } from "../../packages/config-mutations/testing/native.js";
import path from "node:path";
import { resolveConfigPath } from "@poe-code/poe-code-config/core";
import type { FuseFileSystem } from "@poe-code/safe-fs/contracts";
import {
  loadConfiguredServices,
  saveConfiguredService,
  unconfigureService,
  deleteConfig,
  saveConfig,
  loadConfig
} from "./config.js";

describe("config.ts — saveConfig / loadConfig", () => {
  const configPath = resolveConfigPath("/home/user");
  let fs: FuseFileSystem;

  beforeEach(async () => {
    fs = await createFs();
    await mkdirFusePath(fs, path.dirname(configPath), { recursive: true });
  });

  it("saves and loads an API key", async () => {
    await saveConfig({ fs, filePath: configPath, apiKey: "sk-test" });
    await expect(loadConfig({ fs, filePath: configPath })).resolves.toBe("sk-test");
  });

  it("returns null when no key is stored", async () => {
    await expect(loadConfig({ fs, filePath: configPath })).resolves.toBeNull();
  });

  it("deleteConfig removes the config file", async () => {
    await saveConfig({ fs, filePath: configPath, apiKey: "sk-test" });
    await deleteConfig({ fs, filePath: configPath });
    await expect(loadConfig({ fs, filePath: configPath })).resolves.toBeNull();
  });

  it("does not write global config through a symlinked state directory", async () => {
    const outsidePath = "/outside/config.json";
    fs = await createFs();
    await mkdirFusePath(fs, "/home/user", { recursive: true });
    await mkdirFusePath(fs, "/outside", { recursive: true });
    await symlinkFusePath(fs, "/outside", path.dirname(configPath));

    await expect(saveConfig({ fs, filePath: configPath, apiKey: "sk-test" })).rejects.toThrow(
      "symbolic link"
    );
    await expect(statFusePath(fs, outsidePath)).rejects.toBeTruthy();
  });

  it("does not delete global config through a symlinked state directory", async () => {
    const outsidePath = "/outside/config.json";
    fs = await createFs();
    await mkdirFusePath(fs, "/home/user", { recursive: true });
    await mkdirFusePath(fs, "/outside", { recursive: true });
    await writeFuseFile(fs, outsidePath, new TextEncoder().encode("outside"));
    await symlinkFusePath(fs, "/outside", path.dirname(configPath));

    await expect(deleteConfig({ fs, filePath: configPath })).rejects.toThrow("symbolic link");
    await expect(
      readFuseFile(fs, outsidePath).then((bytes) =>
        new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes)
      )
    ).resolves.toBe("outside");
  });
});

describe("config.ts — loadConfiguredServices / saveConfiguredService", () => {
  const configPath = resolveConfigPath("/home/user");
  let fs: FuseFileSystem;

  beforeEach(async () => {
    fs = await createFs();
    await mkdirFusePath(fs, path.dirname(configPath), { recursive: true });
  });

  it("saves and loads configured service metadata", async () => {
    await saveConfiguredService({
      fs,
      filePath: configPath,
      service: "codex",
      metadata: { files: ["/home/user/.codex/config.toml"], provider: "poe" }
    });

    const services = await loadConfiguredServices({ fs, filePath: configPath });
    expect(services["codex"]).toEqual({
      provider: "poe",
      apiShape: "openai-responses",
      files: ["/home/user/.codex/config.toml"]
    });
  });

  it("saves with non-poe provider and preserves it on reload", async () => {
    await saveConfiguredService({
      fs,
      filePath: configPath,
      service: "claude-code",
      metadata: { files: ["/home/user/.claude/settings.json"], provider: "anthropic" }
    });

    const services = await loadConfiguredServices({ fs, filePath: configPath });
    expect(services["claude-code"]!.provider).toBe("anthropic");
    expect(services["claude-code"]!.apiShape).toBe("anthropic-messages");
  });

  it("unconfigureService removes the service entry", async () => {
    await saveConfiguredService({
      fs,
      filePath: configPath,
      service: "codex",
      metadata: { files: [], provider: "poe" }
    });

    await unconfigureService({ fs, filePath: configPath, service: "codex" });
    const services = await loadConfiguredServices({ fs, filePath: configPath });
    expect(services["codex"]).toBeUndefined();
  });

  it("migrateServicesProvider tags missing provider entries with poe", async () => {
    const raw = {
      configured_services: {
        codex: { files: ["/home/user/.codex/config.toml"] }
      }
    };
    await writeFuseFile(fs, configPath, new TextEncoder().encode(JSON.stringify(raw, null, 2)));

    const services = await loadConfiguredServices({ fs, filePath: configPath });
    expect(services["codex"]!.provider).toBe("poe");
  });

  it("migrateServicesProvider does not overwrite existing provider", async () => {
    const raw = {
      configured_services: {
        codex: { files: [], provider: "anthropic" }
      }
    };
    await writeFuseFile(fs, configPath, new TextEncoder().encode(JSON.stringify(raw, null, 2)));
    const warn = vi.fn();

    const services = await loadConfiguredServices({ fs, filePath: configPath, warn });
    expect(services["codex"]!.provider).toBe("anthropic");
    expect(warn).toHaveBeenCalledWith(
      'Unable to derive apiShape for configured service "codex" with provider "anthropic".'
    );
  });
});
