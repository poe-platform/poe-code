import { expect, it, vi } from "vitest";
import { Command } from "commander";
import { createFs, readText } from "../../tests/helpers/config-filesystem.js";
import { statFusePath } from "@poe-code/safe-fs/runtime-core";
import { createCliContainer } from "../cli/container.js";
import { executeConfigure } from "../cli/commands/configure.js";
import { executeUnconfigure } from "../cli/commands/unconfigure.js";

vi.mock("poe-oauth", () => ({ checkAuth: async () => ({ email: "test@example.com" }) }));

const homeDir = "/home/pi-test";
const modelsPath = `${homeDir}/.pi/agent/models.json`;

it("configures Pi with the current catalog and restores existing settings", async () => {
  const original = { providers: { local: { baseUrl: "http://localhost:1234", models: [{ id: "local" }] } } };
  const fs = await createFs({ [modelsPath]: JSON.stringify(original) }, homeDir);
  const httpClient = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ data: [
    { id: "chat-model", supported_endpoints: ["/v1/chat/completions"] },
    { id: "image-model", supported_endpoints: ["/v1/images/generations"] },
    { id: "standard-model" }
  ] }) });
  const container = createCliContainer({ fs, httpClient, prompts: vi.fn(), logger: vi.fn(),
    env: { homeDir, cwd: homeDir, variables: { POE_API_KEY: "test-key", POE_AUTH_BACKEND: "file" } }
  });
  const command = new Command().setOptionValue("yes", true);
  await executeConfigure(command, container, "pi", { provider: "poe" });
  await executeConfigure(command, container, "pi", { provider: "poe" });
  expect(httpClient).toHaveBeenCalledWith("https://api.poe.com/v1/models", {
    headers: { Authorization: "Bearer test-key" }
  });
  expect(JSON.parse(await readText(fs, modelsPath))).toEqual({ providers: {
    ...original.providers,
    poe: { baseUrl: "https://api.poe.com/v1", api: "openai-completions", apiKey: "test-key",
      models: [{ id: "chat-model" }, { id: "standard-model" }] }
  } });
  expect((await statFusePath(fs, modelsPath)).mode! & 0o777).toBe(0o600);
  const isolated = `${homeDir}/.poe-code/pi/agent/models.json`;
  expect(JSON.parse(await readText(fs, isolated)).providers.poe.models).toHaveLength(2);
  await executeUnconfigure(command, container, "pi", {});
  expect(JSON.parse(await readText(fs, modelsPath))).toEqual(original);
});

it.each([
  { ok: false, status: 401, body: {}, message: "401" },
  { ok: true, status: 200, body: { data: [] }, message: "No chat completion models" }
])("does not write configuration when the catalog is unusable ($status)", async ({ ok, status, body, message }) => {
  const fs = await createFs({}, homeDir);
  const container = createCliContainer({ fs, prompts: vi.fn(), logger: vi.fn(),
    httpClient: vi.fn().mockResolvedValue({ ok, status, json: async () => body }),
    env: { homeDir, cwd: homeDir, variables: { POE_API_KEY: "test-key", POE_AUTH_BACKEND: "file" } }
  });
  await expect(executeConfigure(new Command().setOptionValue("yes", true), container, "pi", { provider: "poe" })).rejects.toThrow(message);
  await expect(statFusePath(fs, modelsPath)).rejects.toThrow();
});
