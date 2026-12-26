import { spongeDiagnostic } from "./diagnostics.js";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { BytePath } from "@poe-code/safe-fs/contracts";
import { resolveFuseParent, scopeFuseFileSystem, type FuseEntry } from "@poe-code/safe-fs/runtime-core";
import { openFileOutput } from "safe-bash-contracts/filesystem-output";
import { FsError } from "safe-bash-contracts";
import { PublicDiagnostic } from "safe-bash-contracts/diagnostics";
import { yieldTurn } from "safe-bash-contracts/yield";

import { writeFileOutput } from "safe-bash-contracts/filesystem-output-budget";
import {
  commandRuntimeIdentity,
  concatShellValues,
  getCommandArguments,
  readBytes,
  shellValueBytes,
  writeBytes,
  writeText,
  type ByteSource,
  type CommandContext,
  type CommandDefinition,
  type CommandResult,
  type ShellValue,
  type VirtualShellPlugin,
} from "safe-bash-contracts";

export interface SpongeLimits {
  readonly maxBufferedBytes: number;
}

export interface SpongeCommandsOptions {
  readonly replace?: boolean;
  readonly limits?: Partial<SpongeLimits>;
  readonly maxBufferedBytes?: number;
}

export type SpongeOptions = SpongeCommandsOptions;

export function settings(options: SpongeCommandsOptions = {}): SpongeLimits {
  const limits: SpongeLimits = {
    maxBufferedBytes: options.limits?.maxBufferedBytes ?? options.maxBufferedBytes ?? Infinity,
  };
  for (const [name, value] of Object.entries(limits)) {
    if (value !== Infinity && (!Number.isSafeInteger(value) || value < 1)) throw new RangeError(`Invalid sponge limit: ${name}`);
  }
  return Object.freeze(limits);
}

export function createSpongeCommand(options: SpongeCommandsOptions = {}): CommandDefinition {
  const limits = settings(options);
  return {
    name: "sponge",
    description: "Soak up all standard input before writing to a file",
    runtimeIdentity: commandRuntimeIdentity,
    async execute(context: CommandContext): Promise<CommandResult> {
      let inputBytes = 0;
      const admit = (bytes: number): void => {
        context.signal.throwIfAborted();
        context.inputBudget?.check(inputBytes += bytes);
      };
      context.signal.throwIfAborted();
      const args = getCommandArguments(context);
      let append = false;
      const files: ShellValue[] = [];
      let endOfOptions = false;

      for (const [index, arg] of args.args.entries()) {
        if (!endOfOptions && arg === "--") {
          endOfOptions = true;
          continue;
        }
        if (!endOfOptions && arg.startsWith("-") && arg.length > 1) {
          for (let i = 1; i < arg.length; i++) {
            const ch = arg[i];
            if (ch === "a") append = true;
            else if (ch === "h") {
              await writeText(context.stdout, "sponge [-a] <file>: soak up all input from stdin and write it to <file>\n");
              return { exitCode: 0 };
            }
            else {
              await writeText(context.stderr, `sponge: invalid option -- '${ch}'\n`);
            }
          }
          continue;
        }
        files.push(args.values[index]!);
        if (context.env.POSIXLY_CORRECT !== undefined) break;
      }

      let operation = "failed to read from stdin";
      const storage = new PagedStorage(context);
      try {
        const maxBytes = Math.min(limits.maxBufferedBytes, (context as { limits?: { maxInputBytes?: number } }).limits?.maxInputBytes ?? limits.maxBufferedBytes);
        const start = storage.allocate(0);
        let length = 0, quantum = 0, chunksRead = 0;
        for await (const chunk of readBytes(context.stdin, context.signal)) {
          admit(chunk.byteLength);
          if (chunk.byteLength > maxBytes - length) {
            throw new PublicDiagnostic(`input exceeds maximum buffered size of ${maxBytes} bytes`);
          }
          length += chunk.byteLength;
          // Copy borrowed producer bytes before requesting the next chunk.
          for (let offset = 0; offset < chunk.byteLength; offset += 16384) {
            const bytes = chunk.subarray(offset, offset + 16384);
            operation = "error writing buffer to temporary file";
            await storage.append(bytes);
            operation = "failed to read from stdin";
            quantum += bytes.byteLength;
            if (quantum >= 16384) { quantum = 0; chunksRead = 0; await yieldTurn(context.signal); }
          }
          if (++chunksRead >= 128) { chunksRead = 0; await yieldTurn(context.signal); }
        }
        async function* buffered(): ByteSource {
          for (let offset = 0; offset < length; offset += 16384) {
            const previousOperation = operation;
            operation = "read file";
            const bytes = await storage.read(start + offset, Math.min(16384, length - offset));
            operation = previousOperation;
            yield bytes;
            await yieldTurn(context.signal);
          }
        }

        if (files.length === 0) {
          operation = "error writing buffer to output file";
          for await (const bytes of buffered()) await writeBytes(context.stdout, bytes, context.signal);
          return { exitCode: 0 };
        }

        const target = files[0]!;
        const targetBytes = shellValueBytes(target);
        // Keep traversal components so the filesystem checks each directory before writing.
        const targetPath = new BytePath(targetBytes[0] === 47 ? targetBytes : shellValueBytes(concatShellValues([`${context.cwd}/`, target])));
        const fs = scopeFuseFileSystem(context.fs, () => {}, context.signal);
        context.registerCleanup?.(() => fs.destroy());
        try {
          operation = "error opening output file";
          const parent = await resolveFuseParent(fs, targetPath, { signal: context.signal });
          if (parent.trailingSlash) throw new FsError("ENOTDIR");
          let existing: FuseEntry | undefined;
          try { existing = await fs.lookup(parent.ino, parent.name, { signal: context.signal }); }
          catch (error) {
            context.signal.throwIfAborted();
            if (!(error instanceof FsError) || error.code !== "ENOENT") throw error;
          }
          if (existing && existing.attr.type !== "file") {
            const output = await openFileOutput({ ...context, fs }, targetPath, { flag: "w" });
            operation = "error writing buffer to output file";
            try { for await (const bytes of buffered()) await output.sink.write(bytes); await output.finish(); }
            finally { await output.abort(new FsError("EBADF")); }
          } else {
            if (append && existing && maxBytes !== Infinity && existing.attr.size + BigInt(length) > BigInt(maxBytes)) {
              throw new PublicDiagnostic(`combined output exceeds maximum buffered size of ${maxBytes} bytes`);
            }
            const previousStart = storage.allocate(0);
            let previousLength = 0;
            if (append && existing) {
              operation = "read file";
              const reader = await fs.open(existing.ino, { access: "read", signal: context.signal });
              while (true) {
                const bytes = await fs.read(existing.ino, reader, BigInt(previousLength), 16384, { signal: context.signal });
                if (!bytes.byteLength) break;
                if (bytes.byteLength > maxBytes - length - previousLength) throw new PublicDiagnostic(`combined output exceeds maximum buffered size of ${maxBytes} bytes`);
                admit(bytes.byteLength);
                operation = "error writing buffer to temporary file";
                await storage.append(bytes);
                operation = "read file";
                previousLength += bytes.byteLength;
                await yieldTurn(context.signal);
              }
            }
            let sourceFailed = false;
            async function* source(): AsyncGenerator<Uint8Array> {
              try {
                for (let offset = 0; offset < previousLength; offset += 16384) {
                  operation = "read file";
                  const bytes = await storage.read(previousStart + offset, Math.min(16384, previousLength - offset));
                  operation = "error writing buffer to output file";
                  yield bytes;
                  await yieldTurn(context.signal);
                }
                yield* buffered();
              } catch (error) { sourceFailed = true; throw error; }
            }
            // Admit input output once, before either publication or ordinary writes.
            for await (const bytes of buffered()) await writeFileOutput(context, bytes, async () => {});
            let published: FuseEntry | undefined;
            if (fs.publish && (!existing || existing.attr.revision !== undefined)) {
              try {
                operation = "error writing buffer to output file";
                published = await fs.publish(parent.ino, parent.name, source(), {
                  expected: existing?.attr.revision ?? null,
                  ...(existing?.attr.mode === undefined ? {} : { mode: existing.attr.mode & 0o7777 }),
                  ...(maxBytes === Infinity ? {} : { maxBytes }), signal: context.signal,
                });
              } catch (error) {
                context.signal.throwIfAborted();
                // Replacement may be unavailable even when ordinary writes are allowed.
                // Conflicts, quota failures and I/O errors must still leave the file alone.
                if (sourceFailed || !(error instanceof FsError) || !["ENOTSUP", "EXDEV", "EACCES", "EPERM"].includes(error.code)) throw error;
              }
            }
            if (published) {
              await fs.forget(published.ino, 1);
            } else {
              // Replay the checked snapshot, including old append bytes, after a
              // refused publication. The same filesystem still controls write access.
              operation = "error opening output file";
              const output = await openFileOutput({ ...context, fs, outputBudget: "independent" }, targetPath, { flag: "w" });
              operation = "error writing buffer to output file";
              try { for await (const bytes of source()) await output.sink.write(bytes); await output.finish(); }
              finally { await output.abort(new FsError("EBADF")); }
            }
          }
        } finally { await fs.destroy(); }
        return { exitCode: 0 };
      } catch (err) {
        context.signal.throwIfAborted();
        await writeText(context.stderr, spongeDiagnostic(err, operation));
        return { exitCode: 1 };
      } finally { await storage.close(); }
    },
  };
}

export function createSpongeCommands(options: SpongeCommandsOptions = {}): readonly CommandDefinition[] {
  return [createSpongeCommand(options)];
}

export function spongeCommands(options: SpongeCommandsOptions = {}): VirtualShellPlugin {
  const commands = createSpongeCommands(options);
  const replace = options.replace ?? false;
  return {
    name: "sponge-commands",
    setup(host) {
      if (!replace) {
        for (const command of commands) {
          if (host.commands.has(command.name)) throw new Error(`Command already registered: ${command.name}`);
        }
      }
      for (const command of commands) host.commands.register(command, { replace });
    },
  };
}

const decoder = new TextDecoder("utf-8", { ignoreBOM: true });

export function evalSyncSponge(
  inBytes: Uint8Array | undefined,
  opArgs: readonly string[],
  _readFileSync?: (filePath: string) => Uint8Array | undefined,
  _writeFileSync?: (filePath: string, bytes: Uint8Array) => boolean,
): string | undefined {
  const files: string[] = [];
  let endOfOptions = false;
  for (const arg of opArgs) {
    // Trailing options depend on the invocation environment, unavailable here.
    if (!endOfOptions && files.length > 0 && arg.startsWith("-") && arg.length > 1) return undefined;
    if (!endOfOptions && arg === "--") {
      endOfOptions = true;
      continue;
    }
    if (!endOfOptions && arg.startsWith("-") && arg.length > 1) {
      for (let i = 1; i < arg.length; i++) {
        if (arg[i] === "a") continue;
        else if (arg[i] === "h") return "sponge [-a] <file>: soak up all input from stdin and write it to <file>\n";
        else return undefined;
      }
      continue;
    }
    files.push(arg);
  }
  if (inBytes === undefined) return undefined;
  const payload = inBytes;
  if (files.length === 0) {
    if (payload.some(b => b === 0 || b >= 128)) return undefined;
    return decoder.decode(payload);
  }
  // The synchronous writer mutates existing inodes. Use the command executor
  // for file destinations so hard links and open descriptors retain old data.
  return undefined;
}
