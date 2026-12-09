import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { openRealFuseFileSystem } from "@poe-code/safe-fs/node";
import { readFuseFile, mkdirFusePath } from "@poe-code/safe-fs/runtime-core";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { readFile, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { buildDockerEnvArgs, buildDockerRunArgs } from "./args.js";
import { readDockerBuildContextFiles, type DockerBuildContextFile } from "./build-context.js";
import { buildContextArgs, detectContext } from "./context.js";
import { detectEngine } from "./engine.js";
import { createDockerEnvFile } from "./env-file.js";
import { createHostRunner } from "../host/host-runner.js";
import {
  downloadWorkspace as downloadTransferredWorkspace,
  uploadWorkspace as uploadTransferredWorkspace,
  type WorkspaceTransferEnv,
  type WorkspaceTransferRunnerOptions
} from "../workspace-transfer.js";
import type {
  DockerMount,
  Engine,
  ExecutionState,
  ExecutionEnvFactory,
  OpenSpec,
  OpenedEnv,
  Runner,
  RunHandle,
  RunSpec
} from "../types.js";

interface DockerRuntime {
  type: "docker";
  image?: string;
  dockerfile?: string;
  build_context?: string;
  build_args?: Record<string, string>;
  mounts?: DockerMount[];
  engine?: Engine;
  network?: string;
  extra_args?: string[];
}

interface DetachedJobContext {
  id: string;
  tool: string;
  argv: string[];
}

type DetachedState =
  | { kind: "running" }
  | { kind: "exited"; exitCode: number }
  | { kind: "unreachable" };

interface DockerOpenedEnv extends OpenedEnv {
  setDetachedJobContext(context: DetachedJobContext): void;
}

interface DockerReattachContext {
  engine: Engine;
  context: string | null;
}

export interface BuildDockerRuntimeTemplateInput {
  cwd: string;
  runtime: DockerRuntime;
  state?: ExecutionState;
  runner?: Runner;
  force?: boolean;
}

export interface BuildDockerRuntimeTemplateResult {
  backend: "docker";
  hash: string;
  image: string;
  cached: boolean;
}

const containerCommand = ["sh", "-c", "while :; do sleep 3600; done"] as const;

export const dockerExecutionEnvFactory: ExecutionEnvFactory = {
  type: "docker",
  supportsDetach: true,
  supportsWorkspaceTransfer: true,
  async open(spec): Promise<OpenedEnv> {
    const runtime = parseDockerRuntime(spec.runtime);
    const runner = spec.hostRunner ?? createHostRunner();
    const engine = runtime.engine ?? detectEngine();
    const context = detectContext();
    const image = await resolveImage({
      spec,
      runtime,
      runner,
      engine,
      context
    });
    const containerName = createContainerName();
    const runArgs = buildDockerRunArgs({
      engine,
      context,
      image,
      command: containerCommand[0],
      args: containerCommand.slice(1),
      cwd: undefined,
      env: undefined,
      mounts: runtime.mounts ?? [],
      ports: [],
      network: runtime.network,
      containerName,
      detached: true,
      interactive: true,
      tty: false,
      rm: false,
      extraArgs: runtime.extra_args ?? []
    });
    const [command, ...args] = runArgs;
    const id = (await runAndRead(runner, { command, args, stdout: "pipe", stderr: "pipe" })).trim();

    return createDockerEnv({
      id,
      spec,
      runner,
      engine,
      context
    });
  },
  async attach(envId, context): Promise<OpenedEnv> {
    const reattachContext = parseDockerReattachContext(context?.reattachContext);
    const engine = reattachContext?.engine ?? detectEngine();
    return createDockerEnv({
      id: envId,
      spec: createAttachedSpec(context?.cwd),
      runner: createHostRunner(),
      engine,
      context: reattachContext === undefined ? detectContext() : reattachContext.context,
      attachedJobId: context?.jobId
    });
  }
};

function createDockerEnv(input: {
  id: string;
  spec: OpenSpec;
  runner: Runner;
  engine: Engine;
  context: string | null;
  attachedJobId?: string;
}): DockerOpenedEnv {
  const containerRef = input.id;
  let workspaceTransferEnv: WorkspaceTransferEnv = {
    cwd: input.spec.cwd,
    uploadDir: "/upload",
    workspaceDir: "/workspace"
  };
  let detachedJobContext: DetachedJobContext | null =
    input.attachedJobId === undefined
      ? null
      : { id: input.attachedJobId, tool: input.spec.jobLabel.tool, argv: input.spec.jobLabel.argv };

  return {
    id: containerRef,
    reattachContext: { engine: input.engine, context: input.context },
    job:
      input.attachedJobId === undefined
        ? null
        : createContainerJob(
            containerRef,
            input.runner,
            input.engine,
            input.context,
            detachedJobContext
          ),
    setDetachedJobContext(context) {
      detachedJobContext = context;
    },
    async uploadWorkspace() {
      if (readRunnerSync(input.spec.runner) === "none") {
        return { files: 0, bytes: 0, skipped: [] };
      }
      const remoteFs = createMemoryFuseFileSystem();
      const transferEnv = { ...workspaceTransferEnv, remoteFs };
      let failed = false;
      try {
        const result = await uploadTransferredWorkspace(transferEnv, {
          runner: readWorkspaceTransferRunner(input.spec.runner),
          workspaceExclude: input.spec.uploadIgnoreFiles
        });
        const directory = mkdtempSync(path.join(tmpdir(), "poe-workspace-upload-"));
        const archive = path.join(directory, "workspace.tar");
        const target = input.spec.cwd;
        const token = randomBytes(12).toString("hex");
        const staged = `${target}.upload-${token}`;
        const backup = `${target}.backup-${token}`;
        const remoteArchive = `/tmp/poe-workspace-${token}.tar`;
        try {
          await writeFile(archive, await readFuseFile(remoteFs, "/upload/workspace.tar"));
          await runOrThrow(input.runner, {
            command: input.engine,
            args: [...buildContextArgs(input.engine, input.context), "cp", archive, `${containerRef}:${remoteArchive}`],
            stdout: "pipe", stderr: "pipe"
          });
          await runOrThrow(input.runner, {
            command: input.engine,
            args: [...buildContextArgs(input.engine, input.context), "exec", containerRef, "sh", "-c", [
              "set -e;",
              `mkdir -p ${shellQuote(path.dirname(target))};`,
              `mkdir ${shellQuote(staged)};`,
              `trap ${shellQuote(`rm -rf ${shellQuote(staged)}`)} EXIT;`,
              `tar -xf ${shellQuote(remoteArchive)} -C ${shellQuote(staged)};`,
              `if [ -e ${shellQuote(target)} ] || [ -L ${shellQuote(target)} ]; then mv ${shellQuote(target)} ${shellQuote(backup)}; fi;`,
              `if mv ${shellQuote(staged)} ${shellQuote(target)}; then rm -rf ${shellQuote(backup)};`,
              `else if [ -e ${shellQuote(backup)} ] || [ -L ${shellQuote(backup)} ]; then mv ${shellQuote(backup)} ${shellQuote(target)}; fi; exit 1; fi`
            ].join(" ")],
            stdout: "pipe", stderr: "pipe"
          });
          workspaceTransferEnv = transferEnv;
          return result;
        } finally {
          rmSync(directory, { recursive: true, force: true });
          await runOrThrow(input.runner, {
            command: input.engine,
            args: [...buildContextArgs(input.engine, input.context), "exec", containerRef, "rm", "-f", remoteArchive],
            stdout: "pipe", stderr: "pipe"
          }).catch(() => undefined);
        }
      } catch (error) { failed = true; throw error; }
      finally {
        delete workspaceTransferEnv.remoteFs;
        await remoteFs.destroy().catch(error => { if (!failed) throw error; });
      }
    },
    async downloadWorkspace(opts) {
      const sync = readRunnerSync(input.spec.runner);
      if (sync === "upload" || sync === "none") {
        return { files: 0, bytes: 0, conflicts: [] };
      }
      const directory = mkdtempSync(path.join(tmpdir(), "poe-workspace-download-"));
      let remoteFs: Awaited<ReturnType<typeof openRealFuseFileSystem>> | undefined;
      let failed = false;
      try {
        const target = shellQuote(input.spec.cwd);
        const presence = (await runAndRead(input.runner, {
          command: input.engine,
          args: [...buildContextArgs(input.engine, input.context), "exec", containerRef, "sh", "-c",
            `if [ -L ${target} ]; then printf invalid; elif [ -d ${target} ]; then printf present; elif [ -e ${target} ]; then printf invalid; else printf missing; fi`],
          stdout: "pipe", stderr: "pipe"
        })).trim();
        if (presence === "present") {
          await runOrThrow(input.runner, {
            command: input.engine,
            args: [...buildContextArgs(input.engine, input.context), "cp", `${containerRef}:${input.spec.cwd}`, path.join(directory, "workspace")],
            stdout: "pipe", stderr: "pipe"
          });
        } else if (presence !== "missing") {
          throw new Error("Workspace download requires a directory without a symbolic link root.");
        }
        remoteFs = await openRealFuseFileSystem(directory);
        workspaceTransferEnv.remoteFs = remoteFs;
        if (presence === "missing") await mkdirFusePath(remoteFs, "/workspace");
        return await downloadTransferredWorkspace(workspaceTransferEnv, opts);
      } catch (error) { failed = true; throw error; }
      finally {
        delete workspaceTransferEnv.remoteFs;
        try { await remoteFs?.destroy().catch(error => { if (!failed) throw error; }); }
        finally { rmSync(directory, { recursive: true, force: true }); }
      }
    },
    exec(spec) {
      const envFile = createDockerEnvFile(spec.env);
      try {
        return cleanUpEnvFileAfterRun(input.runner.exec({
          command: input.engine,
          args: [
            ...buildContextArgs(input.engine, input.context),
            "exec",
            ...(spec.stdin === "pipe" || spec.stdin === "inherit" ? ["-i"] : []),
            ...(spec.tty === true ? ["-t"] : []),
            ...(spec.cwd !== undefined ? ["-w", spec.cwd] : []),
            ...buildDockerEnvArgs({ env: spec.env, envFilePath: envFile?.path }),
            containerRef,
            spec.command,
            ...(spec.args ?? [])
          ],
          stdin: spec.stdin,
          stdout: spec.stdout,
          stderr: spec.stderr,
          tty: spec.tty,
          signal: spec.signal,
          killProcessGroup: spec.killProcessGroup
        }), envFile?.cleanup);
      } catch (error) {
        envFile?.cleanup();
        throw error;
      }
    },
    async detach() {
      return createContainerJob(
        containerRef,
        input.runner,
        input.engine,
        input.context,
        detachedJobContext
      );
    },
    shell() {
      const shellSpec = input.spec.shellSpec;
      return this.exec({
        command: shellSpec?.command ?? input.spec.env.SHELL ?? "sh",
        ...(shellSpec?.args ? { args: shellSpec.args } : {}),
        cwd: shellSpec?.cwd ?? input.spec.cwd,
        env: shellSpec && "env" in shellSpec ? shellSpec.env : input.spec.env,
        stdin: "inherit",
        stdout: "inherit",
        stderr: "inherit",
        tty: true,
        signal: shellSpec?.signal
      });
    },
    async close() {
      await runOrThrow(input.runner, {
        command: input.engine,
        args: [...buildContextArgs(input.engine, input.context), "rm", "-f", containerRef],
        stdout: "pipe",
        stderr: "pipe"
      });
    }
  };
}

function parseDockerReattachContext(
  value: Record<string, unknown> | undefined
): DockerReattachContext | undefined {
  if (
    value !== undefined &&
    (value.engine === "docker" || value.engine === "podman") &&
    (value.context === null || typeof value.context === "string")
  ) {
    return { engine: value.engine, context: value.context };
  }

  return undefined;
}

async function resolveImage(input: {
  spec: OpenSpec;
  runtime: DockerRuntime;
  runner: Runner;
  engine: Engine;
  context: string | null;
}): Promise<string> {
  if (input.runtime.image !== undefined) {
    return input.runtime.image;
  }

  const result = await buildDockerRuntimeTemplate({
    cwd: input.spec.cwd,
    runtime: input.runtime,
    state: input.spec.state,
    runner: input.runner
  });
  return result.image;
}

export async function buildDockerRuntimeTemplate(
  input: BuildDockerRuntimeTemplateInput
): Promise<BuildDockerRuntimeTemplateResult> {
  const runner = input.runner ?? createHostRunner();
  const engine = input.runtime.engine ?? detectEngine();
  const context = detectContext();
  const { dockerfilePath, buildContext } = await resolveRuntimeBuildPaths(input.cwd, input.runtime);
  const dockerfileBytes = await readFile(dockerfilePath);
  const buildContextFiles = await readDockerBuildContextFiles(buildContext);
  const hash = hashDockerTemplate(
    dockerfileBytes,
    buildContextFiles,
    input.runtime.build_args ?? {},
    engine
  );
  const cached = input.force ? null : await input.state?.templates.get("docker", hash);

  if (cached?.image !== undefined && (await imageExists(runner, engine, context, cached.image))) {
    return {
      backend: "docker",
      hash,
      image: cached.image,
      cached: true
    };
  }

  const image = `poe-code/local:${hash}`;
  await buildImage({
    runner,
    engine,
    context,
    image,
    dockerfilePath,
    buildContext,
    buildArgs: input.runtime.build_args ?? {}
  });
  await input.state?.templates.put("docker", {
    hash,
    image,
    runtime_type: "docker",
    dockerfile_path: dockerfilePath,
    built_at: new Date().toISOString()
  });

  return {
    backend: "docker",
    hash,
    image,
    cached: false
  };
}

async function resolveRuntimeBuildPaths(
  cwd: string,
  runtime: DockerRuntime
): Promise<{ dockerfilePath: string; buildContext: string }> {
  const dockerfilePath = path.resolve(
    cwd,
    runtime.dockerfile ?? path.join(".poe-code", "Dockerfile")
  );
  const buildContext = path.resolve(cwd, runtime.build_context ?? ".");
  const canonicalCwd = await realpath(cwd);
  const canonicalDockerfilePath = await realpath(dockerfilePath);
  const canonicalBuildContext = await realpath(buildContext);

  assertRuntimePathInsideCwd(canonicalCwd, canonicalDockerfilePath, "runtime.dockerfile");
  assertRuntimePathInsideCwd(canonicalCwd, canonicalBuildContext, "runtime.build_context");

  return {
    dockerfilePath: canonicalDockerfilePath,
    buildContext: canonicalBuildContext
  };
}

function assertRuntimePathInsideCwd(cwd: string, targetPath: string, fieldName: string): void {
  if (!isPathInsideOrEqual(cwd, targetPath)) {
    throw new Error(`${fieldName} must remain inside runtime cwd ${cwd}.`);
  }
}

function isPathInsideOrEqual(rootPath: string, targetPath: string): boolean {
  const relativePath = path.relative(rootPath, targetPath);
  return relativePath === "" || (!relativePath.startsWith("..") && !path.isAbsolute(relativePath));
}

function hashDockerTemplate(
  dockerfileBytes: Buffer,
  buildContextFiles: DockerBuildContextFile[],
  buildArgs: Record<string, string>,
  engine: Engine
): string {
  const hash = createHash("sha256");
  hash.update(dockerfileBytes);
  hash.update("\0");
  hash.update(engine);
  hash.update("\0");
  for (const file of buildContextFiles) {
    hash.update(file.relativePath);
    hash.update("\0");
    hash.update(file.bytes);
    hash.update("\0");
  }
  for (const [key, value] of sortedBuildArgs(buildArgs)) {
    hash.update(key);
    hash.update("=");
    hash.update(value);
    hash.update("\0");
  }
  return hash.digest("hex");
}

async function imageExists(
  runner: Runner,
  engine: Engine,
  context: string | null,
  image: string
): Promise<boolean> {
  const handle = runner.exec({
    command: engine,
    args: [...buildContextArgs(engine, context), "image", "inspect", image],
    stdout: "pipe",
    stderr: "pipe"
  });
  const result = await handle.result;
  return result.exitCode === 0;
}

async function buildImage(input: {
  runner: Runner;
  engine: Engine;
  context: string | null;
  image: string;
  dockerfilePath: string;
  buildContext: string;
  buildArgs: Record<string, string>;
}): Promise<void> {
  await runOrThrow(input.runner, {
    command: input.engine,
    args: [
      ...buildContextArgs(input.engine, input.context),
      "build",
      "--tag",
      input.image,
      "-f",
      input.dockerfilePath,
      ...sortedBuildArgs(input.buildArgs).flatMap(([key, value]) => [
        "--build-arg",
        `${key}=${value}`
      ]),
      input.buildContext
    ],
    stdout: "pipe",
    stderr: "pipe"
  });
}

function parseDockerRuntime(runtime: unknown): DockerRuntime {
  if (!runtime || typeof runtime !== "object" || Array.isArray(runtime)) {
    throw new Error("docker runtime must be an object");
  }
  const record = runtime as Record<string, unknown>;
  if (record.type !== "docker") {
    throw new Error('docker runtime type must be "docker"');
  }
  return record as unknown as DockerRuntime;
}

async function runAndRead(runner: Runner, spec: RunSpec): Promise<string> {
  const handle = runner.exec(spec);
  const stdout = readStream(handle.stdout);
  const stderr = readStream(handle.stderr);
  const result = await handle.result;
  const output = await stdout;
  if (result.exitCode !== 0) {
    const errorOutput = await stderr;
    throw new Error(
      `Command failed with exit code ${result.exitCode}: ${spec.command} ${(spec.args ?? []).join(" ")}${errorOutput ? `\n${errorOutput}` : ""}`
    );
  }
  return output;
}

async function runJobRead(
  runner: Runner,
  spec: RunSpec
): Promise<{ exitCode: number; stdout: Buffer; stderr: string }> {
  spec.signal?.throwIfAborted();
  const controller = new AbortController();
  const signal = spec.signal
    ? AbortSignal.any([spec.signal, controller.signal])
    : controller.signal;
  const handle = runner.exec({ ...spec, signal });
  const reads = [handle.result, readStreamBytes(handle.stdout), readStream(handle.stderr)] as const;
  try {
    const [result, stdout, stderr] = await Promise.all(reads);
    signal.throwIfAborted();
    return { exitCode: result.exitCode, stdout, stderr };
  } catch (error) {
    controller.abort();
    await Promise.allSettled(reads);
    throw error;
  }
}

async function runOrThrow(runner: Runner, spec: RunSpec): Promise<void> {
  await runAndRead(runner, spec);
}

function cleanUpEnvFileAfterRun(handle: RunHandle, cleanup: (() => void) | undefined): RunHandle {
  if (cleanup === undefined) {
    return handle;
  }

  let cleanedUp = false;
  const cleanupOnce = () => {
    if (cleanedUp) {
      return;
    }

    cleanedUp = true;
    try {
      cleanup();
    } catch {
      // Cleanup is best effort; preserve the command result.
    }
  };

  return {
    pid: handle.pid,
    stdin: handle.stdin,
    stdout: handle.stdout,
    stderr: handle.stderr,
    result: handle.result.finally(cleanupOnce),
    kill(signal) {
      handle.kill(signal);
    }
  };
}

async function readStream(stream: NodeJS.ReadableStream | null): Promise<string> {
  if (stream === null) {
    return "";
  }

  stream.setEncoding("utf8");
  const chunks: string[] = [];
  for await (const chunk of stream) {
    chunks.push(String(chunk));
  }
  return chunks.join("");
}

async function readStreamBytes(stream: NodeJS.ReadableStream | null): Promise<Buffer> {
  if (stream === null) {
    return Buffer.alloc(0);
  }

  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk, "utf8") : Buffer.from(chunk as Uint8Array));
  }
  return Buffer.concat(chunks);
}

function sortedBuildArgs(buildArgs: Record<string, string>): Array<[string, string]> {
  return Object.entries(buildArgs).sort(([left], [right]) => left.localeCompare(right));
}

function createContainerName(): string {
  return `poe-env-${randomBytes(6).toString("hex")}`;
}

function readRunnerSync(runner: unknown): "both" | "upload" | "none" | undefined {
  if (typeof runner !== "object" || runner === null || !("sync" in runner)) {
    return undefined;
  }
  const sync = runner.sync;
  return sync === "both" || sync === "upload" || sync === "none" ? sync : undefined;
}

function readWorkspaceTransferRunner(runner: unknown): WorkspaceTransferRunnerOptions | undefined {
  if (typeof runner !== "object" || runner === null) {
    return undefined;
  }
  const record = runner as { upload_max_file_mb?: unknown; workspace?: unknown };
  const uploadMaxFileMb =
    typeof record.upload_max_file_mb === "number" ? record.upload_max_file_mb : undefined;
  const workspace =
    typeof record.workspace === "object" && record.workspace !== null
      && Array.isArray((record.workspace as { exclude?: unknown }).exclude)
      ? { exclude: (record.workspace as { exclude: unknown[] }).exclude.filter((value): value is string => typeof value === "string") }
      : undefined;
  return { ...(uploadMaxFileMb === undefined ? {} : { upload_max_file_mb: uploadMaxFileMb }), ...(workspace === undefined ? {} : { workspace }) };
}

function createContainerJob(
  containerId: string,
  runner: Runner,
  engine: Engine,
  context: string | null,
  detachedJobContext: DetachedJobContext | null = null
) {
  const jobId = detachedJobContext?.id ?? containerId;
  return {
    id: jobId,
    envId: containerId,
    tool: detachedJobContext?.tool ?? "docker",
    argv: detachedJobContext?.argv ?? ["attach", containerId],
    async status(opts?: { signal?: AbortSignal }) {
      if (detachedJobContext !== null) {
        const detached = await readDetachedState(containerId, jobId, runner, engine, context, opts?.signal);
        if (detached.kind === "unreachable") {
          return "lost" as const;
        }
        return detached.kind === "exited" ? ("exited" as const) : ("running" as const);
      }

      const result = await runJobRead(runner, {
        command: engine,
        args: [
          ...buildContextArgs(engine, context),
          "inspect",
          "-f",
          "{{.State.Status}}",
          containerId
        ],
        stdout: "pipe",
        stderr: "pipe",
        signal: opts?.signal
      });
      if (result.exitCode !== 0) {
        return "lost" as const;
      }
      return result.stdout.toString("utf8").trim() === "exited" ? ("exited" as const) : ("running" as const);
    },
    async *stream(opts?: { sinceByte?: number; since?: Date; follow?: boolean; signal?: AbortSignal }) {
      const logFile = shellQuote(`/tmp/poe-jobs/${jobId}.log`);
      const sinceCondition =
        opts?.since === undefined
          ? ""
          : ` && test $(stat -c %Y ${logFile} 2>/dev/null || stat -f %m ${logFile}) -ge ${Math.ceil(
              opts.since.getTime() / 1000
            )}`;
      let byteOffset = opts?.sinceByte ?? 0;
      let pendingBytes: Buffer<ArrayBufferLike> = Buffer.alloc(0);
      let pendingByteOffset = byteOffset;
      let finalRead = false;
      while (true) {
        const spec: RunSpec = {
          command: engine,
          args: [
            ...buildContextArgs(engine, context),
            "exec",
            containerId,
            "sh",
            "-c",
            `test -f ${logFile}${sinceCondition} && tail -c +${byteOffset + 1} ${logFile} || true`
          ],
          stdout: "pipe",
          stderr: "pipe",
          signal: opts?.signal
        };
        const { stdout, stderr, exitCode } = await runJobRead(runner, spec);
        if (exitCode !== 0) {
          throw new Error(
            `Command failed with exit code ${exitCode}: ${spec.command} ${(spec.args ?? []).join(" ")}${stderr ? `\n${stderr}` : ""}`
          );
        }
        if (stdout.byteLength > 0) {
          const combined = pendingBytes.byteLength === 0
            ? stdout
            : Buffer.concat([pendingBytes, stdout]);
          const completeLength = completeUtf8PrefixLength(combined);
          byteOffset += stdout.byteLength;
          pendingBytes = combined.subarray(completeLength);
          const data = combined.subarray(0, completeLength).toString("utf8");
          if (data.length > 0) {
            yield { byteOffset: pendingByteOffset, data };
            pendingByteOffset += completeLength;
          }
        }
        if (opts?.follow !== true || finalRead) {
          return;
        }
        const status = await this.status({ signal: opts?.signal });
        if (status === "exited" && detachedJobContext !== null) {
          finalRead = true;
          continue;
        }
        if (status !== "running") {
          return;
        }
        await sleep(250, undefined, { signal: opts?.signal });
      }
    },
    async wait() {
      if (detachedJobContext !== null) {
        while (true) {
          const detached = await readDetachedState(containerId, jobId, runner, engine, context);
          if (detached.kind === "exited") {
            return { exitCode: detached.exitCode };
          }
          if (detached.kind === "unreachable") {
            // The container is gone, so the command can never report its own exit
            // code: treat it as terminated with an unknown failure.
            return { exitCode: 1 };
          }
          await new Promise<void>((resolve) => setTimeout(resolve, 25));
        }
      }

      const handle = runner.exec({
        command: engine,
        args: [...buildContextArgs(engine, context), "wait", containerId],
        stdout: "pipe",
        stderr: "pipe"
      });
      const stdout = await readStream(handle.stdout);
      const result = await handle.result;
      return { exitCode: parseDockerWaitExitCode(stdout, result.exitCode) };
    },
    async kill(signal?: NodeJS.Signals) {
      const args =
        signal === undefined || signal === "SIGTERM"
          ? ["stop", containerId]
          : ["kill", ...(signal === "SIGKILL" ? [] : [`--signal=${signal}`]), containerId];
      await runOrThrow(runner, {
        command: engine,
        args: [...buildContextArgs(engine, context), ...args],
        stdout: "pipe",
        stderr: "pipe"
      });
    }
  };
}

function parseDockerWaitExitCode(stdout: string, fallbackExitCode: number): number {
  const trimmed = stdout.trim();
  if (trimmed.length === 0) {
    return fallbackExitCode;
  }
  return parseCompleteDecimalExitCode(trimmed, "docker wait");
}

function parseCompleteDecimalExitCode(value: string, source: string): number {
  if (value.length === 0) {
    throw new Error(`${source} returned an invalid exit code: ${JSON.stringify(value)}.`);
  }

  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 48 || code > 57) {
      throw new Error(`${source} returned an invalid exit code: ${JSON.stringify(value)}.`);
    }
  }

  const exitCode = Number(value);
  if (!Number.isSafeInteger(exitCode)) {
    throw new Error(`${source} returned an invalid exit code: ${JSON.stringify(value)}.`);
  }
  return exitCode;
}

function completeUtf8PrefixLength(contents: Buffer): number {
  if (contents.length === 0) {
    return 0;
  }

  let leadIndex = contents.length - 1;
  while (leadIndex >= 0 && isUtf8ContinuationByte(contents[leadIndex]!)) {
    leadIndex -= 1;
  }

  if (leadIndex < 0) {
    return contents.length;
  }

  const expectedLength = utf8SequenceLength(contents[leadIndex]!);
  if (expectedLength === 0) {
    return contents.length;
  }

  const availableLength = contents.length - leadIndex;
  return availableLength < expectedLength ? leadIndex : contents.length;
}

function isUtf8ContinuationByte(byte: number): boolean {
  return byte >= 0x80 && byte <= 0xbf;
}

function utf8SequenceLength(byte: number): number {
  if (byte >= 0xc2 && byte <= 0xdf) {
    return 2;
  }
  if (byte >= 0xe0 && byte <= 0xef) {
    return 3;
  }
  if (byte >= 0xf0 && byte <= 0xf4) {
    return 4;
  }
  return 0;
}

async function readDetachedState(
  containerId: string,
  jobId: string,
  runner: Runner,
  engine: Engine,
  context: string | null,
  signal?: AbortSignal
): Promise<DetachedState> {
  const exitFile = shellQuote(`/tmp/poe-jobs/${jobId}.exit`);
  const result = await runJobRead(runner, {
    command: engine,
    args: [
      ...buildContextArgs(engine, context),
      "exec",
      containerId,
      "sh",
      "-c",
      `test -f ${exitFile} && cat ${exitFile} || true`
    ],
    stdout: "pipe",
    stderr: "pipe",
    signal
  });
  if (result.exitCode !== 0) {
    return { kind: "unreachable" };
  }
  const text = result.stdout.toString("utf8").trim();
  if (text.length === 0) {
    return { kind: "running" };
  }
  return { kind: "exited", exitCode: parseCompleteDecimalExitCode(text, "detached exit marker") };
}

function createAttachedSpec(cwd = "/workspace"): OpenSpec {
  return {
    cwd,
    runtime: {
      type: "docker",
      image: "attached",
      build_args: {},
      mounts: []
    },
    env: {},
    uploadIgnoreFiles: [],
    jobLabel: {
      tool: "docker",
      argv: []
    }
  };
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}
