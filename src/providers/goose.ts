import type { CliEnvironment } from "../cli/environment.js";
import {
  createBinaryExistsCheck,
  createSpawnHealthCheck,
  type CommandRunnerOptions
} from "../utils/command-checks.js";
import { configMutation, fileMutation, type ConfigObject } from "@poe-code/config-mutations";
import { type ServiceInstallDefinition } from "../services/service-install.js";
import { createProvider } from "./create-provider.js";
import type { ProviderSpawnOptions } from "./spawn-options.js";
import { gooseAgent } from "@poe-code/agent-defs";
import { serializeGooseMcpArgs } from "@poe-code/agent-spawn";
import type { ActiveProvider } from "../cli/commands/shared.js";

type GooseConfigureContext = {
  env: CliEnvironment;
  provider: ActiveProvider;
};

type GooseUnconfigureContext = {
  env: CliEnvironment;
};

const CUSTOM_PROVIDER_ID = "custom_poe";
const CUSTOM_PROVIDER_FILE = "~/.config/goose/custom_providers/custom_poe.json";
const GOOSE_CONFIG_FILE = "~/.config/goose/config.yaml";
const GOOSE_SECRETS_FILE = "~/.config/goose/secrets.yaml";
const CUSTOM_PROVIDER_API_KEY_ENV = "CUSTOM_POE_API_KEY";
const GOOSE_FILE_SECRETS_ENV = { GOOSE_DISABLE_KEYRING: "1" };
export const GOOSE_INSTALL_DEFINITION: ServiceInstallDefinition = {
  id: "goose",
  summary: "Goose CLI",
  check: createBinaryExistsCheck("goose", "goose-cli-binary", "Goose CLI binary must exist"),
  steps: [
    {
      id: "install-goose-cli-homebrew-or-script",
      command: "sh",
      args: [
        "-c",
        [
          "if ! command -v brew >/dev/null 2>&1 || ! brew install block-goose-cli; then",
          '  prefix=$(npm prefix -g) && curl -fsSL https://github.com/block/goose/releases/download/stable/download_cli.sh | GOOSE_BIN_DIR="${GOOSE_BIN_DIR:-$prefix/bin}" CONFIGURE=false bash;',
          "fi"
        ].join(" ")
      ],
      platforms: ["darwin"]
    },
    {
      id: "install-goose-cli-script-unix",
      command: "sh",
      args: [
        "-c",
        'prefix=$(npm prefix -g) && curl -fsSL https://github.com/block/goose/releases/download/stable/download_cli.sh | GOOSE_BIN_DIR="${GOOSE_BIN_DIR:-$prefix/bin}" CONFIGURE=false bash'
      ],
      platforms: ["linux"]
    },
    {
      id: "install-goose-cli-script-windows",
      command: "powershell",
      args: [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        [
          "$ErrorActionPreference = 'Stop';",
          "if (-not $env:GOOSE_BIN_DIR) { $env:GOOSE_BIN_DIR = npm prefix -g; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE } };",
          "$env:CONFIGURE = 'false';",
          "irm https://raw.githubusercontent.com/aaif-goose/goose/main/download_cli.ps1 | iex"
        ].join(" ")
      ],
      platforms: ["win32"]
    }
  ],
  successMessage: "Installed Goose CLI."
};

function buildCustomProvider(
  baseUrl: string
): ConfigObject {
  return {
    name: CUSTOM_PROVIDER_ID,
    engine: "openai",
    display_name: "Poe",
    description: "Poe OpenAI-compatible API",
    api_key_env: CUSTOM_PROVIDER_API_KEY_ENV,
    base_url: `${baseUrl}/chat/completions`,
    supports_streaming: true,
    requires_auth: true
  };
}

const GOOSE_MODE_ENV: Record<string, string> = {
  yolo: "auto",
  edit: "smart_approve",
  read: "chat"
};

function buildRunOptions(options: ProviderSpawnOptions): {
  args: string[];
  commandOptions?: CommandRunnerOptions;
} {
  const baseArgs = [
    "run",
    "--provider",
    CUSTOM_PROVIDER_ID,
    ...(options.model ? ["--model", options.model] : []),
    "--output-format",
    "text"
  ];

  const mcpArgs = options.mcpServers ? serializeGooseMcpArgs(options.mcpServers) : [];
  const modeEnv =
    options.mode && GOOSE_MODE_ENV[options.mode]
      ? { GOOSE_MODE: GOOSE_MODE_ENV[options.mode] }
      : undefined;
  const commandEnv = { ...GOOSE_FILE_SECRETS_ENV, ...(modeEnv ?? {}) };

  if (options.useStdin) {
    return {
      args: [...baseArgs, ...mcpArgs, "--instructions", "-", ...(options.args ?? [])],
      commandOptions: {
        ...(options.cwd ? { cwd: options.cwd } : {}),
        env: commandEnv,
        stdin: options.prompt
      }
    };
  }

  return {
    args: [...baseArgs, ...mcpArgs, "--text", options.prompt, ...(options.args ?? [])],
    commandOptions: { ...(options.cwd ? { cwd: options.cwd } : {}), env: commandEnv }
  };
}

export const gooseService = createProvider<
  GooseConfigureContext,
  GooseUnconfigureContext,
  ProviderSpawnOptions
>({
  ...gooseAgent,
  supportsStdinPrompt: true,
  supportsMcpSpawn: true,
  isolatedEnv: {
    agentBinary: gooseAgent.binaryName!,
    configProbe: { kind: "isolatedFile", relativePath: ".config/goose/config.yaml" },
    env: {
      HOME: { kind: "isolatedDir", relativePath: "" },
      XDG_CONFIG_HOME: { kind: "isolatedDir", relativePath: ".config" }
    }
  },
  manifest: {
    configure: [
      fileMutation.ensureDirectory({ path: "~/.config/goose/custom_providers" }),
      fileMutation.backup({ target: CUSTOM_PROVIDER_FILE, once: true }),
      fileMutation.backup({ target: GOOSE_CONFIG_FILE, once: true }),
      fileMutation.backup({ target: GOOSE_SECRETS_FILE, once: true }),
      configMutation.transform({
        target: CUSTOM_PROVIDER_FILE,
        transform: (document, ctx) => {
          const { provider } = (ctx ?? {}) as unknown as GooseConfigureContext;
          const content: ConfigObject = {
            ...document,
            ...buildCustomProvider(provider?.baseUrl ?? ""),
            // Goose requires the catalog field even when selection is per run.
            models: document.models ?? []
          };
          return { content, changed: JSON.stringify(document) !== JSON.stringify(content) };
        }
      }),
      configMutation.merge({
        target: GOOSE_CONFIG_FILE,
        format: "yaml",
        value: () => {
          return {
            GOOSE_PROVIDER: CUSTOM_PROVIDER_ID,
            GOOSE_DISABLE_KEYRING: true
          };
        }
      }),
      configMutation.merge({
        target: GOOSE_SECRETS_FILE,
        format: "yaml",
        value: (ctx) => {
          const { provider } = (ctx ?? {}) as unknown as GooseConfigureContext;
          return {
            [CUSTOM_PROVIDER_API_KEY_ENV]: provider?.credential
          };
        }
      })
    ],
    unconfigure: [
      fileMutation.remove({ target: CUSTOM_PROVIDER_FILE }),
      configMutation.prune({
        target: GOOSE_CONFIG_FILE,
        format: "yaml",
        onlyIf: (document) => document.GOOSE_PROVIDER === CUSTOM_PROVIDER_ID,
        shape: {
          GOOSE_PROVIDER: true,
          GOOSE_MODEL: true,
          GOOSE_DISABLE_KEYRING: true
        }
      }),
      configMutation.prune({
        target: GOOSE_SECRETS_FILE,
        format: "yaml",
        shape: {
          [CUSTOM_PROVIDER_API_KEY_ENV]: true
        }
      }),
      fileMutation.restoreBackup({ target: CUSTOM_PROVIDER_FILE }),
      fileMutation.restoreBackup({ target: GOOSE_CONFIG_FILE }),
      fileMutation.restoreBackup({ target: GOOSE_SECRETS_FILE })
    ]
  },
  install: GOOSE_INSTALL_DEFINITION,
  test(context) {
    return context.runCheck(
      createSpawnHealthCheck("goose", {
        model: context.model,
        expectedOutput: "GOOSE_OK"
      })
    );
  },
  spawn(context, options) {
    const { args, commandOptions } = buildRunOptions(options);
    return commandOptions
      ? context.command.runCommand("goose", args, commandOptions)
      : context.command.runCommand("goose", args);
  }
});

export const provider = gooseService;
