import { createFs } from "../../../packages/config-mutations/testing/native.js";
import { mkdirFusePath } from "@poe-code/safe-fs/runtime-core";
import { describe, it, expect, beforeEach, vi } from "vitest";
import { Command } from "commander";
import { createCliContainer } from "../container.js";
import { registerInstallCommand } from "./install.js";
import { createProviderStub } from "../../../tests/provider-stub.js";
import type { FuseFileSystem } from "@poe-code/safe-fs/contracts";
import type { ProviderService } from "../service-registry.js";

const withSpinnerMock = vi.hoisted(() =>
  vi.fn(async <T>({ fn }: { fn: () => Promise<T> }) => await fn())
);

vi.mock("toolcraft-design", async (importOriginal) => {
  const actual = await importOriginal<typeof import("toolcraft-design")>();
  return {
    ...actual,
    withSpinner: withSpinnerMock
  };
});

const cwd = "/repo";
const homeDir = "/home/test";

async function createMemFs(): Promise<FuseFileSystem> {
  const fs = await createFs({}, homeDir);
  await mkdirFusePath(fs, homeDir, { recursive: true });
  await mkdirFusePath(fs, cwd, { recursive: true });
  return fs;
}

function createBaseProgram(): Command {
  const program = new Command();
  program.exitOverride();
  program.name("poe-code").option("-y, --yes").option("--dry-run");
  return program;
}

async function createInstallProgram(install: ProviderService["install"], logs: string[] = []): Promise<Command> {
  const container = createCliContainer({
    fs: await createMemFs(),
    prompts: vi.fn().mockResolvedValue({}),
    env: { cwd, homeDir },
    logger: (message) => {
      logs.push(message);
    }
  });
  container.registry.register(createProviderStub({
    name: "test-service",
    label: "Test Service",
    install
  }));

  const program = createBaseProgram();
  registerInstallCommand(program, container);
  return program;
}

describe("install command progress", () => {
  beforeEach(() => {
    withSpinnerMock.mockClear();
  });

  it("wraps provider installs in a progress spinner", async () => {
    const install = vi.fn(async () => {});
    const program = await createInstallProgram(install);

    await program.parseAsync(["node", "cli", "install", "test-service"]);

    expect(install).toHaveBeenCalledOnce();
    expect(withSpinnerMock).toHaveBeenCalledWith(
      expect.objectContaining({
        message: "Installing Test Service...",
        fn: expect.any(Function)
      })
    );
  });

  it("does not show a progress spinner during dry runs", async () => {
    const install = vi.fn(async () => {});
    const program = await createInstallProgram(install);

    await program.parseAsync(["node", "cli", "--dry-run", "install", "test-service"]);

    expect(install).toHaveBeenCalledOnce();
    expect(withSpinnerMock).not.toHaveBeenCalled();
  });
});

describe("install command outcome reporting", () => {
  beforeEach(() => {
    withSpinnerMock.mockClear();
  });

  it("reports the agent as already installed when the provider changed nothing", async () => {
    const logs: string[] = [];
    const program = await createInstallProgram(async () => false, logs);

    await program.parseAsync(["node", "cli", "install", "test-service"]);

    expect(logs).toContain("Test Service is already installed.");
    expect(logs).not.toContain("Installed Test Service.");
  });

  it("reports a completed install when the provider installed the agent", async () => {
    const logs: string[] = [];
    const program = await createInstallProgram(async () => true, logs);

    await program.parseAsync(["node", "cli", "install", "test-service"]);

    expect(logs).toContain("Installed Test Service.");
    expect(logs).not.toContain("Test Service is already installed.");
  });

  it("reports a completed install when the provider reports no outcome", async () => {
    const logs: string[] = [];
    const program = await createInstallProgram(async () => {}, logs);

    await program.parseAsync(["node", "cli", "install", "test-service"]);

    expect(logs).toContain("Installed Test Service.");
  });

  it("does not claim success when the provider install fails", async () => {
    const logs: string[] = [];
    const program = await createInstallProgram(async () => {
      throw new Error("npm install exited with code 1");
    }, logs);

    await expect(program.parseAsync(["node", "cli", "install", "test-service"])).rejects.toThrow(
      /npm install exited with code 1/
    );

    expect(logs.some((line) => line.includes("Installed Test Service"))).toBe(false);
  });
});

describe("install command default agent", () => {
  it("announces the built-in default agent that --yes selected", async () => {
    const logs: string[] = [];
    const container = createCliContainer({
      fs: await createMemFs(),
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: (message) => {
        logs.push(message);
      }
    });
    const program = createBaseProgram();
    registerInstallCommand(program, container);

    await program.parseAsync(["node", "cli", "--yes", "--dry-run", "install"]);

    expect(logs.join("\n")).toContain("Using default agent: claude-code (built-in default");
  });

  it("does not announce a default agent when the agent is explicit", async () => {
    const logs: string[] = [];
    const program = await createInstallProgram(async () => {}, logs);

    await program.parseAsync(["node", "cli", "--yes", "install", "test-service"]);

    expect(logs.join("\n")).not.toContain("Using default agent");
  });
});
