import { piAgent } from "@poe-code/agent-defs";
import { configMutation, fileMutation, isConfigObject } from "@poe-code/config-mutations";
import type { ActiveProvider } from "../cli/commands/shared.js";
import { createBinaryExistsCheck, createSpawnHealthCheck } from "../utils/command-checks.js";
import { createProvider } from "./create-provider.js";

type PiConfiguration = {
  provider: ActiveProvider;
  models: Array<{ id: string }>;
};

export const provider = createProvider<PiConfiguration>({
  ...piAgent,
  supportsStdinPrompt: true,
  isolatedEnv: {
    agentBinary: piAgent.binaryName!,
    configProbe: { kind: "isolatedFile", relativePath: "agent/models.json" },
    env: { PI_CODING_AGENT_DIR: { kind: "isolatedDir", relativePath: "agent" } }
  },
  async extendConfigurePayload({ payload, httpClient }) {
    const { provider } = payload as PiConfiguration;
    const response = await httpClient(`${provider.baseUrl}/models`, {
      headers: { Authorization: `Bearer ${provider.credential}` }
    });
    if (!response.ok) {
      throw new Error(`Could not load Pi models from ${provider.id}: HTTP ${response.status}.`);
    }
    const body = await response.json();
    const models = isConfigObject(body) && Array.isArray(body.data)
      ? body.data.filter((model) => isConfigObject(model) && typeof model.id === "string" &&
          (!Array.isArray(model.supported_endpoints) || model.supported_endpoints.includes("/v1/chat/completions")))
        .map((model) => ({ id: (model as { id: string }).id }))
      : [];
    if (models.length === 0) {
      throw new Error(`No chat completion models available from ${provider.id} for Pi.`);
    }
    return { models };
  },
  manifest: {
    configure: [
      fileMutation.ensureDirectory({ path: "~/.pi/agent" }),
      fileMutation.backup({ target: "~/.pi/agent/models.json", once: true }),
      configMutation.merge({
        target: "~/.pi/agent/models.json",
        value: (context) => {
          const { provider, models } = context as unknown as PiConfiguration;
          return { providers: { [provider.id]: {
            baseUrl: provider.baseUrl,
            api: "openai-completions",
            apiKey: provider.credential,
            models
          } } };
        }
      }),
      fileMutation.chmod({ target: "~/.pi/agent/models.json", mode: 0o600 })
    ],
    unconfigure: [fileMutation.restoreBackup({ target: "~/.pi/agent/models.json" })]
  },
  install: {
    id: "pi",
    summary: "Pi CLI",
    check: createBinaryExistsCheck("pi", "pi-cli-binary", "Pi CLI must start"),
    steps: [{ id: "install-pi-cli-npm", command: "npm", args: ["install", "-g", "@earendil-works/pi-coding-agent"] }],
    successMessage: "Installed Pi CLI via npm."
  },
  test(context) {
    return context.runCheck(createSpawnHealthCheck("pi", {
      model: context.model,
      expectedOutput: "PI_OK"
    }));
  }
});
