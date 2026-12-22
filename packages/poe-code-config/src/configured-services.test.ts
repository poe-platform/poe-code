import { resolveFusePath, writeFuseFile, readFuseDirectory } from "@poe-platform/safe-fs/runtime-core";
import { createFs as createMockFs, readText } from "../tests/filesystem.js";
import { readFileIfExists } from "@poe-code/config-mutations";
import type { FuseFileSystem } from "@poe-platform/safe-fs/contracts";
import { describe, expect, it, vi } from "vitest";
import {
  loadConfiguredServices,
  saveConfiguredService,
  unconfigureService
} from "./configured-services.js";

const homeDir = "/home/test";
const configPath = `${homeDir}/.poe-code/config.json`;

async function withObjectPrototypeProperties<T>(
  properties: Record<string, unknown>,
  callback: () => Promise<T>
): Promise<T> {
  const originals = new Map<string, PropertyDescriptor | undefined>();
  for (const [key, value] of Object.entries(properties)) {
    originals.set(key, Object.getOwnPropertyDescriptor(Object.prototype, key));
    Object.defineProperty(Object.prototype, key, {
      configurable: true,
      value,
      writable: true
    });
  }

  try {
    return await callback();
  } finally {
    for (const [key, descriptor] of originals) {
      if (descriptor === undefined) {
        delete (Object.prototype as Record<string, unknown>)[key];
      } else {
        Object.defineProperty(Object.prototype, key, descriptor);
      }
    }
  }
}

describe("configured services", () => {
  it("persists Pi chat completion compatibility", async () => {
    const fs = await createMockFs(undefined, homeDir);
    await saveConfiguredService({ fs, filePath: configPath, service: "pi", metadata: { provider: "poe", files: [] } });
    const warn = vi.fn();
    await expect(loadConfiguredServices({ fs, filePath: configPath, warn })).resolves.toMatchObject({
      pi: { provider: "poe", apiShape: "openai-chat-completions" }
    });
    expect(warn).not.toHaveBeenCalled();
  });

  it("saves agents with their own authentication without compatibility warnings", async () => {
    const fs = await createMockFs(undefined, homeDir);
    const warn = vi.fn();
    await saveConfiguredService({ fs, filePath: configPath, service: "cursor", metadata: { provider: "none", files: [] }, warn });
    await expect(loadConfiguredServices({ fs, filePath: configPath, warn })).resolves.toEqual({
      cursor: { provider: "none", files: [] }
    });
    expect(warn).not.toHaveBeenCalled();
  });

  it("derives apiShape when saving a new service entry", async () => {
    const fs = await createMockFs(undefined, homeDir);

    await saveConfiguredService({
      fs,
      filePath: configPath,
      service: "claude-code",
      metadata: {
        provider: "poe",
        files: ["/home/test/.claude/settings.json"]
      }
    });

    expect(await readFileIfExists(fs, "/home/test/.poe-code/config.json")).toMatchInlineSnapshot(`
      "{
        "configured_services": {
          "claude-code": {
            "provider": "poe",
            "apiShape": "anthropic-messages",
            "files": [
              "/home/test/.claude/settings.json"
            ]
          }
        }
      }
      "
    `);
  });

  it("preserves non-secret configuration preferences for isolated repair", async () => {
    const fs = await createMockFs(undefined, homeDir);

    await saveConfiguredService({
      fs,
      filePath: configPath,
      service: "codex",
      metadata: {
        provider: "cloudflare",
        files: ["/home/test/.codex/config.toml"],
        model: "@cf/meta/llama-3.1-8b-instruct",
        reasoningEffort: "high",
        baseUrl: "https://gateway.example.test/",
        shapeBaseUrl: ["openai-responses=https://responses.example.test"]
      }
    });

    await expect(loadConfiguredServices({ fs, filePath: configPath })).resolves.toMatchObject({
      codex: {
        provider: "cloudflare",
        model: "@cf/meta/llama-3.1-8b-instruct",
        reasoningEffort: "high",
        baseUrl: "https://gateway.example.test/",
        shapeBaseUrl: ["openai-responses=https://responses.example.test"]
      }
    });
  });

  it("saves a configured service named __proto__", async () => {
    const fs = await createMockFs(undefined, homeDir);

    await saveConfiguredService({
      fs,
      filePath: configPath,
      service: "__proto__",
      metadata: {
        provider: "poe",
        files: ["/tmp/proto.toml"]
      },
      warn: () => undefined
    });

    const services = await loadConfiguredServices({
      fs,
      filePath: configPath,
      warn: () => undefined
    });
    expect(Object.hasOwn(services, "__proto__")).toBe(true);
    expect(services.__proto__).toEqual({
      provider: "poe",
      files: ["/tmp/proto.toml"]
    });
  });

  it("ignores inherited legacy credential document fields", async () => {
    const fs = await createMockFs({ "~/.poe-code/credentials.json": "{}\n" }, homeDir);

    await withObjectPrototypeProperties(
      {
        apiKey: "polluted-key",
        configured_services: {
          codex: {
            provider: "poe",
            files: ["/polluted"]
          }
        }
      },
      async () => {
        await expect(loadConfiguredServices({ fs, filePath: configPath })).resolves.toEqual({});
      }
    );

    expect(await readFileIfExists(fs, "/home/test/.poe-code/config.json")).toBeNull();
    expect(await readFileIfExists(fs, "/home/test/.poe-code/credentials.json")).toBeNull();
  });

  it("ignores inherited configured service metadata fields", async () => {
    const fs = await createMockFs(
      {
        "~/.poe-code/config.json": '{"configured_services":{"codex":{}}}\n'
      },
      homeDir
    );

    await withObjectPrototypeProperties(
      {
        provider: "cloudflare",
        apiShape: "google-generations",
        files: ["/polluted"],
        model: "polluted-model",
        reasoningEffort: "high",
        baseUrl: "https://polluted.example.test",
        shapeBaseUrl: ["openai-responses=https://polluted.example.test"]
      },
      async () => {
        await expect(
          loadConfiguredServices({ fs, filePath: configPath, readOnly: true })
        ).resolves.toEqual({
          codex: {
            provider: "poe",
            files: []
          }
        });
      }
    );
  });

  it("does not unconfigure an absent inherited constructor service", async () => {
    const fs = await createMockFs(
      {
        "~/.poe-code/config.json":
          '{"configured_services":{"codex":{"provider":"poe","files":[]}}}\n'
      },
      homeDir
    );

    await expect(
      unconfigureService({ fs, filePath: configPath, service: "constructor" })
    ).resolves.toBe(false);
    await expect(loadConfiguredServices({ fs, filePath: configPath })).resolves.toHaveProperty(
      "codex"
    );
  });

  it("migrates missing apiShape on read and preserves it on save", async () => {
    const fs = await createMockFs(
      {
        "~/.poe-code/config.json": `${JSON.stringify(
          {
            configured_services: {
              "claude-code": {
                provider: "poe",
                files: ["/home/test/.claude/settings.json"]
              }
            }
          },
          null,
          2
        )}\n`
      },
      homeDir
    );

    const services = await loadConfiguredServices({ fs, filePath: configPath });
    await saveConfiguredService({
      fs,
      filePath: configPath,
      service: "claude-code",
      metadata: services["claude-code"]!
    });

    expect(await readFileIfExists(fs, "/home/test/.poe-code/config.json")).toMatchInlineSnapshot(`
      "{
        "configured_services": {
          "claude-code": {
            "provider": "poe",
            "apiShape": "anthropic-messages",
            "files": [
              "/home/test/.claude/settings.json"
            ]
          }
        }
      }
      "
    `);
  });

  it("migrates existing service entries before saving another service", async () => {
    const fs = await createMockFs(
      {
        "~/.poe-code/config.json": `${JSON.stringify(
          {
            configured_services: {
              "claude-code": {
                provider: "poe",
                files: ["/home/test/.claude/settings.json"]
              }
            }
          },
          null,
          2
        )}\n`
      },
      homeDir
    );

    await saveConfiguredService({
      fs,
      filePath: configPath,
      service: "codex",
      metadata: {
        provider: "poe",
        files: ["/home/test/.codex/config.toml"]
      }
    });

    expect(
      JSON.parse((await readFileIfExists(fs, "/home/test/.poe-code/config.json")) as string)
    ).toEqual({
      configured_services: {
        "claude-code": {
          provider: "poe",
          apiShape: "anthropic-messages",
          files: ["/home/test/.claude/settings.json"]
        },
        codex: {
          provider: "poe",
          apiShape: "openai-responses",
          files: ["/home/test/.codex/config.toml"]
        }
      }
    });
  });

  it("rolls back layered migrations when a project migration cannot be committed", async () => {
    const globalPath = "/home/test/.poe-code/config.json";
    const projectPath = "/workspace/.poe-code/config.json";
    const base = await createMockFs(
      {
        "~/.poe-code/config.json": '{"configured_services":{"codex":{"files":["/global"]}}}\n',
        "/workspace/.poe-code/config.json":
          '{"configured_services":{"opencode":{"files":["/project"]}}}\n'
      },
      homeDir
    );
    const projectParent = await resolveFusePath(base, "/workspace/.poe-code");
    const fs: FuseFileSystem = {
      ...base,
      async rename(parent, name, destination, newName, options) {
        if (await base.sameInode!(destination, projectParent.ino))
          throw new Error("project write offline");
        await base.rename!(parent, name, destination, newName, options);
      }
    };

    await expect(
      loadConfiguredServices({ fs, filePath: globalPath, projectFilePath: projectPath })
    ).rejects.toThrow("project write offline");
    expect(JSON.parse(await readText(base, globalPath))).toEqual({
      configured_services: { codex: { files: ["/global"] } }
    });
    expect(JSON.parse(await readText(base, projectPath))).toEqual({
      configured_services: { opencode: { files: ["/project"] } }
    });
    await projectParent.forget();
  });

  it("keeps separate invalid legacy credential backups created in the same millisecond", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-03-23T12:34:56.789Z"));

    try {
      const fs = await createMockFs({ "~/.poe-code/credentials.json": "first invalid\n" }, homeDir);

      await expect(loadConfiguredServices({ fs, filePath: configPath })).resolves.toEqual({});
      await writeFuseFile(
        fs,
        `${homeDir}/.poe-code/credentials.json`,
        new TextEncoder().encode("second invalid\n")
      );
      await expect(loadConfiguredServices({ fs, filePath: configPath })).resolves.toEqual({});

      const backups = (
        await readFuseDirectory(fs, `${homeDir}/.poe-code`).then((entries) =>
          entries.map((entry) => new TextDecoder().decode(entry.name))
        )
      ).filter((entry) => entry.includes(".invalid-"));
      expect(backups).toEqual(
        expect.arrayContaining([
          "credentials.json.invalid-2026-03-23T12-34-56-789Z.json",
          "credentials.json.invalid-2026-03-23T12-34-56-789Z-1.json"
        ])
      );
      expect(
        await Promise.all(
          backups.map(async (entry) => await readFileIfExists(fs, `${homeDir}/.poe-code/${entry}`))
        )
      ).toEqual(expect.arrayContaining(["first invalid\n", "second invalid\n"]));
    } finally {
      vi.useRealTimers();
    }
  });

  it("cleans a partial legacy credential reset temp file when invalid recovery fails", async () => {
    const legacyPath = `${homeDir}/.poe-code/credentials.json`;
    const base = await createMockFs({ "~/.poe-code/credentials.json": "not json\n" }, homeDir);
    let failingHandle: unknown;
    const fs: FuseFileSystem = {
      ...base,
      async create(parent, name, options) {
        const opened = await base.create!(parent, name, options);
        const targetPath = "/home/test/.poe-code/" + new TextDecoder().decode(name);
        if (targetPath.startsWith(`${legacyPath}.`) && targetPath.endsWith(".tmp")) {
          failingHandle = opened.fh;
        }
        return opened;
      },
      async write(ino, fh, offset, bytes, options) {
        if (fh === failingHandle) {
          await base.write!(ino, fh, offset, new TextEncoder().encode("partial\n"), options);
          throw new Error("legacy reset disk full");
        }
        return base.write!(ino, fh, offset, bytes, options);
      }
    };

    await expect(loadConfiguredServices({ fs, filePath: configPath })).rejects.toThrow(
      "legacy reset disk full"
    );

    const entries = await readFuseDirectory(base, `${homeDir}/.poe-code`).then((entries) =>
      entries.map((entry) => new TextDecoder().decode(entry.name))
    );
    expect(entries.some((entry) => entry.includes(".tmp"))).toBe(false);
    await expect(readText(base, legacyPath)).resolves.toBe("not json\n");
  });

  it("cleans partial legacy credential reset temps after inherited existing-path errors", async () => {
    const legacyPath = `${homeDir}/.poe-code/credentials.json`;
    const base = await createMockFs({ "~/.poe-code/credentials.json": "not json\n" }, homeDir);
    let tempPath: string | undefined;
    let failingHandle: unknown;
    const fs: FuseFileSystem = {
      ...base,
      async create(parent, name, options) {
        const opened = await base.create!(parent, name, options);
        const targetPath = "/home/test/.poe-code/" + new TextDecoder().decode(name);
        if (targetPath.startsWith(`${legacyPath}.`) && targetPath.endsWith(".tmp")) {
          failingHandle = opened.fh;
          tempPath = targetPath;
        }
        return opened;
      },
      async write(ino, fh, offset, bytes, options) {
        if (fh === failingHandle) {
          await base.write!(ino, fh, offset, new TextEncoder().encode("partial\n"), options);
          throw new Error("legacy reset temp exists");
        }
        return base.write!(ino, fh, offset, bytes, options);
      }
    };

    await withObjectPrototypeProperties({ code: "EEXIST" }, async () => {
      await expect(loadConfiguredServices({ fs, filePath: configPath })).rejects.toThrow(
        "legacy reset temp exists"
      );
    });

    expect(tempPath).toBeDefined();
    expect(await readFileIfExists(base, tempPath ?? "")).toBeNull();
    await expect(readText(base, legacyPath)).resolves.toBe("not json\n");
  });

  it("cleans a partial invalid legacy credential backup when recovery fails", async () => {
    const legacyPath = `${homeDir}/.poe-code/credentials.json`;
    const base = await createMockFs({ "~/.poe-code/credentials.json": "not json\n" }, homeDir);
    let backupPath: string | undefined;
    let failingHandle: unknown;
    const fs: FuseFileSystem = {
      ...base,
      async create(parent, name, options) {
        const opened = await base.create!(parent, name, options);
        const targetPath = "/home/test/.poe-code/" + new TextDecoder().decode(name);
        if (targetPath.includes(".invalid-")) {
          failingHandle = opened.fh;
          backupPath = targetPath;
        }
        return opened;
      },
      async write(ino, fh, offset, bytes, options) {
        if (fh === failingHandle) {
          await base.write!(ino, fh, offset, new TextEncoder().encode("partial backup\n"), options);
          throw new Error("legacy backup disk full");
        }
        return base.write!(ino, fh, offset, bytes, options);
      }
    };

    await expect(loadConfiguredServices({ fs, filePath: configPath })).rejects.toThrow(
      "legacy backup disk full"
    );

    expect(backupPath).toBeDefined();
    expect(await readFileIfExists(base, backupPath ?? "")).toBeNull();
    await expect(readText(base, legacyPath)).resolves.toBe("not json\n");
  });

  it("does not rewrite or warn when apiShape already exists", async () => {
    const fs = await createMockFs(
      {
        "~/.poe-code/config.json": `${JSON.stringify(
          {
            configured_services: {
              codex: {
                provider: "legacy-provider",
                apiShape: "openai-responses",
                files: ["/home/test/.codex/config.toml"]
              }
            }
          },
          null,
          2
        )}\n`
      },
      homeDir
    );
    const warn = vi.fn();
    const writeSpy = vi.spyOn(fs, "write");

    await expect(loadConfiguredServices({ fs, filePath: configPath, warn })).resolves.toEqual({
      codex: {
        provider: "legacy-provider",
        apiShape: "openai-responses",
        files: ["/home/test/.codex/config.toml"]
      }
    });

    expect(warn).not.toHaveBeenCalled();
    expect(writeSpy).not.toHaveBeenCalled();
  });

  it("does not load an arbitrary apiShape string as typed metadata", async () => {
    const fs = await createMockFs(
      {
        "~/.poe-code/config.json":
          '{"configured_services":{"codex":{"provider":"poe","apiShape":"attacker-shape","files":[]}}}\n'
      },
      homeDir
    );

    await expect(loadConfiguredServices({ fs, filePath: configPath })).resolves.toEqual({
      codex: {
        provider: "poe",
        apiShape: "openai-responses",
        files: []
      }
    });
  });

  it("does not rewrite or warn after apiShape migration has already run", async () => {
    const fs = await createMockFs(
      {
        "~/.poe-code/config.json": `${JSON.stringify(
          {
            configured_services: {
              "claude-code": {
                provider: "poe",
                files: ["/home/test/.claude/settings.json"]
              }
            }
          },
          null,
          2
        )}\n`
      },
      homeDir
    );
    const warn = vi.fn();

    await loadConfiguredServices({ fs, filePath: configPath, warn });
    const writeSpy = vi.spyOn(fs, "write");
    await loadConfiguredServices({ fs, filePath: configPath, warn });

    expect(warn).not.toHaveBeenCalled();
    expect(writeSpy).not.toHaveBeenCalled();
  });

  it("warns and leaves apiShape unset when compatibility cannot be resolved", async () => {
    const fs = await createMockFs(
      {
        "~/.poe-code/config.json": `${JSON.stringify(
          {
            configured_services: {
              "claude-code": {
                provider: "legacy-provider",
                files: ["/home/test/.claude/settings.json"]
              }
            }
          },
          null,
          2
        )}\n`
      },
      homeDir
    );
    const warn = vi.fn();

    await expect(loadConfiguredServices({ fs, filePath: configPath, warn })).resolves.toEqual({
      "claude-code": {
        files: ["/home/test/.claude/settings.json"],
        provider: "legacy-provider"
      }
    });
    expect(warn).toHaveBeenCalledWith(
      'Unable to derive apiShape for configured service "claude-code" with provider "legacy-provider".'
    );
    expect(await readFileIfExists(fs, "/home/test/.poe-code/config.json")).toContain(
      '"provider": "legacy-provider"'
    );
    expect(await readFileIfExists(fs, "/home/test/.poe-code/config.json")).not.toContain(
      "apiShape"
    );
  });
});
