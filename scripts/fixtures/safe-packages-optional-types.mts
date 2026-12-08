import { createInstallCommand as subpathInstallCommand, type InstallLimits } from "@poe-platform/safe-bash/commands/install";
import { Shell, CommandRegistry, agentCommands } from "@poe-platform/safe-bash";
import { mapfileExtension as publicMapfileExtension, readExtension as publicReadExtension, type ReadExtensionOptions as PublicReadExtensionOptions } from "@poe-platform/safe-bash";
import {
  createYesCommand as publicYesCommand, createYesCommands as publicYesCommands, yesCommands as publicYesPlugin,
  createDdCommand as publicDdCommand, createDdCommands as publicDdCommands, ddCommands as publicDdPlugin,
  createShufCommand as publicShufCommand, createShufCommands as publicShufCommands, shufCommands as publicShufPlugin,
} from "@poe-platform/safe-bash";
import { parsePlaywrightOperationOutcome, validatePlaywrightSessionName, type PlaywrightOperationOutcome } from "@poe-platform/safe-bash/playwright";

declare const storedSessionName: unknown;
validatePlaywrightSessionName(storedSessionName);
const validatedSessionName: string = storedSessionName;
const receipt: PlaywrightOperationOutcome = parsePlaywrightOperationOutcome({ operationId: validatedSessionName, status: "unknown" });
void receipt;
import type { CommandDefinition, VirtualShellPlugin, ShellOptions } from "@poe-platform/safe-bash";
import { createMemoryFileSystem, createMountFuseFileSystem, openFuseFile } from "@poe-platform/safe-fs";
import type { FuseFileSystem, FuseFileHandle } from "@poe-platform/safe-fs";
import type { FileOutputOpenOptions } from "@poe-platform/safe-bash/contracts/filesystem-output";
import {
  Shell as OptionalShell, agentCommands as optionalAgentCommands,
  createYesCommand, createYesCommands, yesCommands,
  createCmpCommand, createCmpCommands, cmpCommands,
  createDdCommand, createDdCommands, ddCommands,
  createShufCommand, createShufCommands, shufCommands,
  createTruncateCommand, createTruncateCommands, truncateCommands,
  createInstallCommand, createInstallCommands, installCommands,
  createYqCommand, createYqCommands, yqCommands,
  createDeviceFileSystem, arraysExtension, jobsExtension, mapfileExtension, readExtension, trapExtension,
} from "./safe-packages-opt-in.mjs";
import type {
  YesCommandOptions, YesCommandsOptions, CmpCommandsOptions, CmpLimits,
  DdCommandsOptions, DdFileHandle, DdFileOpener, DdFileRequest,
  ShufCommandsOptions, TruncateCommandsOptions,
  InstallCommandsOptions, InstallModeRequest, InstallContextRequest,
  YqCommandsOptions, YqLimits, DeviceFileSystem, ReadExtensionOptions,
  TrapExtensionOptions, TrapSignalHost, ShellExtension,
  ShellBindingReference, ShellBindingResult, ShellExtensionContext, ShellExecutionCheckpoint,
  PreparedShellChild, ShellChildPreparation, ShellListTerminatorContext,
} from "./safe-packages-opt-in.mjs";
import type {
  ShellExtension as HostExtension, ShellExtensionContext as HostContext,
  ShellBindingReference as HostReference, ShellIndexedWriter, ShellInputBorrow, ShellInputObserver,
  RawRecord, ReadLine,
} from "@poe-platform/safe-bash/optional-host";

type Same<Left, Right> = (<Value>() => Value extends Left ? 1 : 2) extends (<Value>() => Value extends Right ? 1 : 2) ? true : false;
type Assert<Condition extends true> = Condition;
type PublicExtension = NonNullable<ShellOptions["extensions"]>[number];
export type InstalledIdentity = [
  Assert<Same<typeof subpathInstallCommand, typeof createInstallCommand>>,
  Assert<Same<typeof publicMapfileExtension, typeof mapfileExtension>>,
  Assert<Same<typeof publicReadExtension, typeof readExtension>>,
  Assert<Same<PublicReadExtensionOptions, ReadExtensionOptions>>,
  Assert<Same<typeof Shell, typeof OptionalShell>>,
  Assert<Same<typeof agentCommands, typeof optionalAgentCommands>>,
  Assert<Same<ShellExtension, HostExtension>>,
  Assert<Same<ShellExtension, PublicExtension>>,
  Assert<Same<ShellExtensionContext, HostContext>>,
  Assert<Same<ShellBindingReference, HostReference>>,
];
export type InstalledOptions = [
  YesCommandOptions, YesCommandsOptions, CmpCommandsOptions, CmpLimits,
  DdCommandsOptions, DdFileHandle, DdFileOpener, DdFileRequest,
  ShufCommandsOptions, TruncateCommandsOptions, InstallCommandsOptions,
  InstallModeRequest, InstallContextRequest, YqCommandsOptions, YqLimits,
  DeviceFileSystem, ReadExtensionOptions, TrapExtensionOptions, TrapSignalHost,
  ShellBindingResult<void>, PreparedShellChild, ShellChildPreparation,
  ShellListTerminatorContext, ShellIndexedWriter, ShellInputBorrow, ShellInputObserver,
  RawRecord, ReadLine,
];

export async function installedOptionalConsumer(signalHost: TrapSignalHost): Promise<void> {
  const definitions: readonly CommandDefinition[] = [
    publicYesCommand(), publicDdCommand(), publicShufCommand(),
    ...publicYesCommands(), ...publicDdCommands(), ...publicShufCommands(),
    createYesCommand(), createCmpCommand(), createDdCommand(), createShufCommand(),
    createTruncateCommand(), createInstallCommand({ limits: { maxFileBytes: 1024 } satisfies InstallLimits }), createYqCommand(),
    ...createYesCommands(), ...createCmpCommands(), ...createDdCommands(), ...createShufCommands(),
    ...createTruncateCommands(), ...createInstallCommands(), ...createYqCommands(),
  ];
  const registry = new CommandRegistry();
  for (const definition of definitions) registry.register(definition, { replace: true });
  const plugins: readonly VirtualShellPlugin[] = [
    publicYesPlugin(), publicDdPlugin(), publicShufPlugin(),
    yesCommands(), cmpCommands(), ddCommands(), shufCommands(), truncateCommands(),
    installCommands(), yqCommands(),
  ];
  const devices: DeviceFileSystem = createDeviceFileSystem();
  const fs: FuseFileSystem = createMountFuseFileSystem([{ path: "/", core: createMemoryFileSystem().fuse!, readOnly: false }, { path: "/dev", core: devices, readOnly: false }]);
  const readOptions: ReadExtensionOptions = { nonTerminalInput: true };
  const trapOptions: TrapExtensionOptions = { signalNames: { SIGUSR1: 30 }, signalHost };
  const extensions: readonly ShellExtension[] = [arraysExtension(), jobsExtension(), mapfileExtension({ replace: true }), readExtension(readOptions), trapExtension(trapOptions)];
  const shell = new Shell({ fs, extensions }).use(agentCommands());
  try {
    for (const plugin of plugins) shell.use(plugin);
    const output: Uint8Array = (await shell.exec("yes typed | head -n1")).stdoutBytes;
    void output;
  } finally { await shell.dispose(); }
}

export const checkpointPoints: readonly ShellExecutionCheckpoint[] = ["loop-body-complete", "child-job-install", "source-input-read"];
export const indexedSyntax: NonNullable<ShellExtension["syntax"]> = { indexedElementOperators: true };
export const optionalWaitBridge: Pick<ShellExtensionContext, "interruptWait" | "waitInterruptibly"> = {};
export async function installedWaitBridge(context: ShellExtensionContext): Promise<number | undefined> {
  const accepted: boolean | undefined = context.interruptWait?.(158);
  void accepted;
  const result = await context.waitInterruptibly?.(async signal => { signal.throwIfAborted(); return { childStatus: 7 }; });
  if (result?.kind === "completed") {
    const value: { childStatus: number } = result.value;
    return value.childStatus;
  }
  if (result?.kind === "interrupted") return result.status;
  return undefined;
}

export type InstalledExclusiveFileIdentity = [
  Assert<Same<ReturnType<FuseFileSystem["open"]>, Promise<FuseFileHandle>>>,
  Assert<Same<ReturnType<NonNullable<FuseFileSystem["write"]>>, Promise<number>>>,
  Assert<Same<FileOutputOpenOptions["flag"], "w" | "a" | "wx">>,
];

export async function installedExclusiveFileConsumer(fs: FuseFileSystem, bytes: Uint8Array, signal: AbortSignal): Promise<number> {
  if (!fs.write) throw new Error("File writing is required");
  const options: FileOutputOpenOptions = { flag: "wx", mode: 0o600 };
  const owner = await openFuseFile(fs, "/stage", { ...options, signal });
  try {
    return await fs.write(owner.ino, owner.fh, 0n, bytes, { signal });
  } finally { await owner.release(); }
}
