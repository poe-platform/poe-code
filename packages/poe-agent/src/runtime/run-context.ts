import { openRealFuseFileSystem } from "#agent-platform";
import { createAgentRuntime, type AgentOptions, type AgentRuntime } from "./filesystem.js";
import { HookRegistry } from "./hooks.js";
import { createFileAwarenessTracker, type FileAwarenessTracker } from "./file-awareness.js";
import type { McpServerConfig } from "./plugin-types.js";
import { PromptRegistry } from "./prompts.js";
import { ToolRegistry } from "./tools.js";
import type { ChatMessage } from "./types.js";

export type DisposeHook = () => void | Promise<void>;

export type RunContextLogger = {
  error(message: string, error?: unknown): void;
};

export type CreateRunContextOptions = AgentOptions & {
  customFs?: boolean;
  activeSkills?: string[];
  logger?: RunContextLogger;
  cwd?: string;
  fileAwareness?: FileAwarenessTracker;
};

function normalizeActiveSkills(activeSkills?: string[]): string[] {
  const seen = new Set<string>();
  const normalized: string[] = [];

  for (const value of activeSkills ?? []) {
    const name = value.trim();
    if (name.length === 0 || seen.has(name)) {
      continue;
    }

    seen.add(name);
    normalized.push(name);
  }

  return normalized;
}

export class RunContext {
  readonly messages: ChatMessage[] = [];
  readonly tools = new ToolRegistry();
  readonly runtime: AgentRuntime;
  readonly prompts: PromptRegistry;
  readonly hooks: HookRegistry;
  readonly session = new Map<string, unknown>();
  readonly mcpServers: McpServerConfig[] = [];
  readonly activeSkills: string[];
  readonly fileAwareness: FileAwarenessTracker;
  readonly abortController = new AbortController();
  readonly childRuns = new Set<Promise<unknown>>();

  readonly #logger: RunContextLogger;
  #ownsFileSystem: boolean;
  readonly #disposeHooks: DisposeHook[] = [];

  #disposing?: Promise<void>;
  #disposed = false;

  constructor(options: CreateRunContextOptions & { fs: AgentRuntime["fs"] }, ownsFileSystem: boolean) {
    this.#ownsFileSystem = ownsFileSystem;
    this.runtime = createAgentRuntime(options, this.abortController.signal);
    this.prompts = new PromptRegistry(this.runtime);
    this.hooks = new HookRegistry(this.runtime);
    this.activeSkills = normalizeActiveSkills(options.activeSkills);
    this.#logger = options.logger ?? console;
    this.fileAwareness =
      options.fileAwareness ?? createFileAwarenessTracker(this.runtime.cwd);
  }

  get logger(): RunContextLogger {
    return this.#logger;
  }

  registerDisposeHook(hook: DisposeHook): void {
    this.#disposeHooks.push(hook);
  }

  trackChildRun<T>(childRun: Promise<T>): Promise<T> {
    this.childRuns.add(childRun);
    void childRun.then(
      () => {
        this.childRuns.delete(childRun);
      },
      () => {
        this.childRuns.delete(childRun);
      }
    );

    return childRun;
  }

  getChildRunCount(): number {
    return this.childRuns.size;
  }

  async dispose(): Promise<void> {
    if (this.#disposed) {
      return;
    }

    if (this.#disposing) {
      return this.#disposing;
    }

    this.#disposing = this.#disposeInternal();

    try {
      await this.#disposing;
      this.#disposed = true;
      this.#disposeHooks.length = 0;
      this.childRuns.clear();
    } finally {
      this.#disposing = undefined;
    }
  }

  async #disposeInternal(): Promise<void> {
    let failure: { reason: unknown } | undefined;
    try {
      if (!this.abortController.signal.aborted) {
        this.abortController.abort();
      }
  
      const errors: unknown[] = [];
      const failedHooks: DisposeHook[] = [];
  
      for (let index = this.#disposeHooks.length - 1; index >= 0; index -= 1) {
        const hook = this.#disposeHooks[index];
        if (!hook) {
          continue;
        }
  
        try {
          await hook();
        } catch (error) {
          errors.push(error);
          failedHooks.unshift(hook);
          this.#logger.error("Dispose hook failed.", error);
        }
      }
  
      this.#disposeHooks.splice(0, this.#disposeHooks.length, ...failedHooks);
  
      if (errors.length > 0) {
        throw new AggregateError(errors, "RunContext disposal failed.");
      }
    } catch (reason) { failure = { reason }; }
    if (this.#ownsFileSystem) {
      try {
        await this.runtime.fs.destroy();
        this.#ownsFileSystem = false;
      } catch (reason) { failure ??= { reason }; }
    }
    if (failure) throw failure.reason;
  }
}

export async function createRunContext(options: CreateRunContextOptions = {}): Promise<RunContext> {
  const fs = options.fs ?? await openRealFuseFileSystem("/");
  try {
    const context = new RunContext({ ...options, fs, customFs: options.customFs ?? options.fs !== undefined }, options.fs === undefined);
    return context;
  } catch (error) {
    if (!options.fs) await fs.destroy().catch(() => {});
    throw error;
  }
}
