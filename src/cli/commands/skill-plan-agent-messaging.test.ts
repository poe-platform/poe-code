import { describe, it, expect, vi, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { mkdirFusePath } from "@poe-code/safe-fs/runtime-core";
import type { FuseFileSystem } from "@poe-code/safe-fs/contracts";
import { ValidationError } from "../errors.js";
import { createProgram } from "../program.js";

const cwd = "/repo";
const homeDir = "/home/test";

async function createMemFs(): Promise<FuseFileSystem> {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await mkdirFusePath(fs, cwd, { recursive: true });
  await mkdirFusePath(fs, homeDir, { recursive: true });
  return fs;
}

async function runCli(argv: string[]): Promise<unknown> {
  const program = createProgram({
    fs: await createMemFs(),
    prompts: vi.fn().mockResolvedValue({}),
    env: { cwd, homeDir },
    logger: () => {},
    suppressCommanderOutput: true
  });
  return program.parseAsync(["node", "cli", ...argv]);
}

async function captureError(argv: string[]): Promise<Error> {
  try {
    await runCli(argv);
  } catch (error) {
    return error as Error;
  }
  throw new Error("expected the command to reject");
}

describe("skill commands share the unknown-agent message", () => {
  it.each(["kimi", "kimi-cli"])("rejects removed agent %s through the CLI", async (agent) => {
    const error = await captureError(["skill", "configure", agent, "--yes"]);
    expect(error).toBeInstanceOf(ValidationError);
    expect(error.message).toContain(`Unknown agent "${agent}".`);
  });

  for (const command of ["configure", "unconfigure"] as const) {
    it(`skill ${command} lists skill-capable agents and suggests a match`, async () => {
      const error = await captureError(["skill", command, "claude-cod", "--yes"]);
      expect(error).toBeInstanceOf(ValidationError);
      expect(error.message).toContain('Unknown agent "claude-cod".');
      expect(error.message).toContain("Did you mean: claude-code?");
      expect(error.message).toContain("Agents supporting skill:");
    });
  }


  it("advertises alias-inclusive skill agents in help so it matches configure", async () => {
    const program = createProgram({
      fs: await createMemFs(),
      prompts: vi.fn().mockResolvedValue({}),
      env: { cwd, homeDir },
      logger: () => {},
      suppressCommanderOutput: true
    });
    const skill = program.commands.find((command) => command.name() === "skill");
    const configure = skill?.commands.find((command) => command.name() === "configure");
    const help = configure?.helpInformation() ?? "";
    for (const alias of ["claude", "cursor-agent", "gemini"]) {
      expect(help).toContain(alias);
    }
  });
});

describe("plan install shares the unknown-agent message", () => {
  it("lists supported agents for an unknown agent", async () => {
    const error = await captureError(["plan", "install", "--agent", "claude-cod", "--local", "--yes"]);
    expect(error).toBeInstanceOf(ValidationError);
    expect(error.message).toContain('Unknown agent "claude-cod".');
    expect(error.message).toContain("Agents supporting skill:");
  });

  it("explains that Pi does not support skill configuration", async () => {
    const error = await captureError(["plan", "install", "--agent", "pi", "--local", "--yes"]);
    expect(error).toBeInstanceOf(ValidationError);
    expect(error.message).toContain('Agent "pi" does not support skill.');
    expect(error.message).toContain("pi supports: spawn, configure, install, test.");
  });

});
