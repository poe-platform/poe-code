import { createCliContainer } from "./container.js";
import { executeLogin } from "./commands/login.js";
import { homedir } from "node:os";
import { Command } from "commander";
import { vol } from "memfs";
import { expect, it, vi } from "vitest";
import { claudeCodeService } from "../providers/claude-code.js";
import { createTestCommandContext } from "../../tests/test-command-context.js";
import { createCliMain } from "./bootstrap.js";

vi.mock("../providers/index.js", () => ({ getDefaultProviders: () => [] }));
vi.mock("poe-oauth", () => ({ checkAuth: async () => ({ email: "test@example.com" }) }));
vi.mock("node:fs/promises", async () => (await import("memfs")).fs.promises);

it("boots on Windows and persists a configuration through the CLI filesystem", async () => {
  const platform = process.platform;
  const argv = process.argv;
  const exitCode = process.exitCode;
  const target = String.raw`D:\Users\Ada\.claude\settings.json`;
  vol.mkdirSync(process.cwd(), { recursive: true });
  vol.mkdirSync(homedir(), { recursive: true });
  const homeDir = String.raw`D:\Users\Ada`;
  vol.mkdirSync(homeDir, { recursive: true });
  try {
    Object.defineProperty(process, "platform", { value: "win32" });
    const main = createCliMain(({ fs }) => new Command().action(async () => {
      const container = createCliContainer({
        fs, prompts: vi.fn(), logger: vi.fn(),
        env: { homeDir, cwd: homeDir, platform: "win32", variables: { POE_AUTH_BACKEND: "file" } }
      });
      await executeLogin(new Command(), container, { apiKey: "test-key" });
      const credential = await container.readApiKey();
      expect(credential).toBe("test-key");
      await claudeCodeService.configure({
        fs, env: container.env, command: createTestCommandContext(fs),
        options: {
          env: container.env, model: "test/claude",
          provider: {
            id: "poe", apiShape: "anthropic-messages", credential: credential!,
            baseUrl: "https://api.poe.com", agentBaseUrl: "https://api.poe.com", extraEnv: {}
          }
        }
      });
    }));
    process.argv = ["node", "poe-code"];
    await main();
    expect(process.exitCode).toBe(exitCode);
    expect(JSON.parse(vol.readFileSync(target, "utf8") as string).env.ANTHROPIC_BASE_URL).toBe("https://api.poe.com");
  } finally {
    process.argv = argv;
    process.exitCode = exitCode;
    Object.defineProperty(process, "platform", { value: platform });
    vol.reset();
  }
});
