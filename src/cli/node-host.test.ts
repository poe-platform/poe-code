import { createCliContainer } from "./container.js";
import { executeLogin } from "./commands/login.js";
import { executeUnconfigure } from "./commands/unconfigure.js";
import { executeLogout } from "./commands/logout.js";
import { executeConfigure } from "./commands/configure.js";
import { homedir } from "node:os";
import { Command } from "commander";
import { vol } from "memfs";
import { expect, it, vi } from "vitest";
import { claudeCodeService } from "../providers/claude-code.js";
import { createCliMain } from "./bootstrap.js";

vi.mock("../providers/index.js", () => ({ getDefaultProviders: () => [] }));
vi.mock("poe-oauth", () => ({ checkAuth: async () => ({ email: "test@example.com" }) }));
vi.mock("node:fs/promises", async () => (await import("memfs")).fs.promises);
vi.mock("@poe-code/safe-fs/fs/real", () => ({
  openRealFuseFileSystem: () => { throw new Error("Native filesystem unavailable"); }
}));

it.each(["win32", "darwin", "linux"] as const)("boots on %s and persists configuration without native assets", async targetPlatform => {
  const platform = process.platform;
  const argv = process.argv;
  const exitCode = process.exitCode;
  const target = targetPlatform === "win32" ? String.raw`D:\Users\Ada\.claude\settings.json` : "/home/Ada/.claude/settings.json";
  vol.mkdirSync(process.cwd(), { recursive: true });
  vol.mkdirSync(homedir(), { recursive: true });
  const homeDir = targetPlatform === "win32" ? String.raw`D:\Users\Ada` : "/home/Ada";
  vol.mkdirSync(homeDir, { recursive: true });
  try {
    Object.defineProperty(process, "platform", { value: targetPlatform });
    const main = createCliMain(({ fs }) => new Command().action(async () => {
      const container = createCliContainer({
        fs, prompts: vi.fn(), logger: vi.fn(),
        env: { homeDir, cwd: homeDir, platform: targetPlatform, variables: { POE_AUTH_BACKEND: "file" } }
      });
      await executeLogin(new Command(), container, { apiKey: "test-key" });
      const credential = await container.readApiKey();
      expect(credential).toBe("test-key");
      container.registry.register(claudeCodeService);
      const original = { theme: "dark", env: { CUSTOM: "keep" } };
      const directory = targetPlatform === "win32" ? String.raw`D:\Users\Ada\.claude` : "/home/Ada/.claude";
      vol.mkdirSync(directory, { recursive: true });
      vol.writeFileSync(target, JSON.stringify(original));
      const command = new Command().setOptionValue("yes", true);
      await executeConfigure(command, container, "claude-code", { provider: "poe" });
      await executeConfigure(command, container, "claude-code", { provider: "poe" });
      const configured = JSON.parse(vol.readFileSync(target, "utf8") as string);
      expect(configured.env.ANTHROPIC_BASE_URL).toBe("https://api.poe.com");
      expect(configured.env.CUSTOM).toBe("keep");
      await executeUnconfigure(command, container, "claude-code", {});
      expect(JSON.parse(vol.readFileSync(target, "utf8") as string)).toEqual(original);
      await executeLogout(command, container);
      expect(await container.providerRegistry.isLoggedIn("poe")).toBe(false);
    }));
    process.argv = ["node", "poe-code"];
    await main();
    expect(process.exitCode).toBe(exitCode);
  } finally {
    process.argv = argv;
    process.exitCode = exitCode;
    Object.defineProperty(process, "platform", { value: platform });
    vol.reset();
  }
});
