import * as os from "node:os";
import type { FuseFileSystem } from "@poe-code/safe-fs/contracts";
import type { CliContainer } from "../cli/container.js";
import { createCliEnvironment } from "../cli/environment.js";
import { createServiceRegistry } from "../cli/service-registry.js";
import { createCommandContextFactory } from "../cli/context.js";
import { createPromptLibrary } from "../cli/prompts.js";
import { checkAuth } from "poe-oauth";
import { createOptionResolvers } from "../cli/options.js";
import { createLoggerFactory } from "../cli/logger.js";
import { ErrorLogger } from "../cli/error-logger.js";
import { runCommand } from "@poe-code/agent-spawn";
import { getDefaultProviders } from "../providers/index.js";
import {
  allAuthProviders,
  ProviderRegistry,
  poeProvider,
  type AuthProvider
} from "@poe-code/providers";
import * as nodeFsSync from "node:fs";
import { createSecretStore, MigratingSecretStore, type SecretStore } from "auth-store";
import {
  providerCredentialFileName,
  usesLegacyPoeCredentialMirror
} from "../cli/provider-auth-storage.js";

export interface SdkContainerOptions {
  fs: FuseFileSystem;
  /** Working directory (defaults to process.cwd()) */
  cwd?: string;
  /** Home directory (defaults to os.homedir()) */
  homeDir?: string;
  /** Environment variables (defaults to process.env) */
  variables?: Record<string, string | undefined>;
  /** Enable verbose logging (defaults to false) */
  verbose?: boolean;
}

/**
 * Creates a lightweight container for SDK usage.
 * Uses real file system and command runner.
 * No prompts needed (non-interactive).
 * Minimal logger (silent by default).
 */
export function createSdkContainer(options: SdkContainerOptions): CliContainer {
  const cwd = options?.cwd ?? process.cwd();
  const homeDir = options?.homeDir ?? os.homedir();
  const variables = options?.variables ?? process.env;
  const verbose = options?.verbose ?? false;

  const environment = createCliEnvironment({
    cwd,
    homeDir,
    platform: process.platform,
    variables
  });

  // Silent logger for SDK - only emits if verbose
  const silentEmitter = verbose ? undefined : () => {};
  const loggerFactory = createLoggerFactory(silentEmitter);

  // Create error logger with sync fs
  const errorLogger = new ErrorLogger({
    fs: nodeFsSync as any,
    logDir: environment.logDir,
    logToStderr: false
  });
  loggerFactory.setErrorLogger(errorLogger);

  const fs = options.fs;

  const contextFactory = createCommandContextFactory({ fs });
  const authProviders = allAuthProviders;
  const requireAuthProvider = (providerId: string): AuthProvider => {
    const provider = authProviders.find((candidate) => candidate.id === providerId);
    if (!provider) {
      throw new Error(`Unknown provider: "${providerId}".`);
    }
    return provider;
  };

  const createAuthStore = (defaultFileName: string): SecretStore =>
    createSecretStore({
      backendEnvVar: "POE_AUTH_BACKEND",
      env: variables,
      platform: process.platform,
      fileStore: {
        fs,
        salt: "poe-code:encrypted-file-auth-store:v1",
        defaultDirectory: ".poe-code",
        defaultFileName,
        getHomeDirectory: () => homeDir
      }
    }).store;

  const legacyAuthStore = createAuthStore("credentials.enc");
  const providerAuthStores = new Map<string, SecretStore>();
  const getProviderAuthStore = (provider: AuthProvider): SecretStore => {
    const credentialFileName = providerCredentialFileName(provider);
    const cached = providerAuthStores.get(credentialFileName);
    if (cached) {
      return cached;
    }
    const store = createAuthStore(credentialFileName);
    const providerStore =
      usesLegacyPoeCredentialMirror(provider) ? new MigratingSecretStore(store, legacyAuthStore) : store;
    providerAuthStores.set(credentialFileName, providerStore);
    return providerStore;
  };

  const poeAuthStore = getProviderAuthStore(poeProvider);

  const readApiKey = poeAuthStore.get.bind(poeAuthStore);
  const writeApiKey = poeAuthStore.set.bind(poeAuthStore);
  const deleteApiKey = poeAuthStore.delete.bind(poeAuthStore);

  const createPreviewProviderStore = (providerId: string, previewFs: FuseFileSystem): SecretStore | undefined => {
    const provider = requireAuthProvider(providerId);
    const createPreviewStore = (defaultFileName: string) =>
      createSecretStore({
        backendEnvVar: "POE_AUTH_BACKEND",
        env: variables,
        platform: process.platform,
        fileStore: {
          fs: previewFs,
          salt: "poe-code:encrypted-file-auth-store:v1",
          defaultDirectory: ".poe-code",
          defaultFileName,
          getHomeDirectory: () => homeDir
        }
      });
    const store = createPreviewStore(providerCredentialFileName(provider));
    if (store.backend !== "file") {
      return undefined;
    }
    return usesLegacyPoeCredentialMirror(provider)
      ? new MigratingSecretStore(store.store, createPreviewStore("credentials.enc").store)
      : store.store;
  };

  // No-op prompts for SDK (non-interactive)
  const noopPrompts = async () => {
    throw new Error("SDK does not support interactive prompts");
  };

  const promptLibrary = createPromptLibrary();

  const optionResolvers = createOptionResolvers({
    prompts: noopPrompts,
    promptLibrary,
    apiKeyStore: {
      read: readApiKey,
      write: writeApiKey
    },
    confirm: async () => true,
    checkAuth: async (apiKey) => (await checkAuth({ apiKey })) !== null
  });

  const registry = createServiceRegistry();

  const providerRegistry = new ProviderRegistry(
    authProviders,
    getProviderAuthStore,
    {
      envVars: variables
    }
  );

  const providers = getDefaultProviders().filter((adapter) => !adapter.disabled);
  for (const adapter of providers) {
    registry.register(adapter);
  }

  // HTTP client using global fetch
  const httpClient = async (url: string, init?: RequestInit) => {
    const response = await globalThis.fetch(url, init);
    return {
      ok: response.ok,
      status: response.status,
      json: () => response.json()
    };
  };

  const container: CliContainer = {
    env: environment,
    fs,
    prompts: noopPrompts,
    promptLibrary,
    loggerFactory,
    errorLogger,
    options: optionResolvers,
    contextFactory,
    registry,
    providerRegistry,
    httpClient,
    commandRunner: runCommand,
    providers,
    dependencies: {
      fs,
      prompts: noopPrompts,
      env: {
        cwd,
        homeDir,
        platform: process.platform,
        variables
      }
    },
    readApiKey,
    writeApiKey,
    deleteApiKey,
    createPreviewProviderStore
  };

  return container;
}
