import { prepareCopyBackup } from "safe-bash-io-engine/commands/copy-backup";
import { readDirectory } from "safe-bash-io-engine/commands/directory-admission";
import { filesystemOutputBudgets } from "safe-bash-contracts/filesystem-output-budget";
import { writeFileOutput } from "safe-bash-contracts/filesystem-output";
import { resolveFuseParent, resolveFusePath, scopeFuseFileSystem } from "@poe-code/safe-fs/runtime-core";
import { withArchiveInputByteBudget } from "safe-bash-io-engine/commands/archive/internal";

import { readVolumes, writeVolumes } from "./volumes.js";
import { prepareIncremental } from "./incremental.js";
import { createArchive,manifest } from "./create.js";
import { readArchive } from "./extract.js";
import { compareArchive,mutateArchive } from "./modes.js";
import { parseOptions } from "./options.js";
import { autodetected,compressed,recorded } from "./stream.js";
import { readBytes,writeBytes,type ByteSource,type CommandDefinition,type CommandContext,type VirtualShellPlugin } from "safe-bash-contracts";
import { publicDiagnosticMessage } from "safe-bash-contracts/diagnostics";
import { escapeText } from "safe-bash-contracts/escaping";
import { encodeBytes } from "safe-bash-io-engine/byte-encoding";
import { Budget,bounded,display,fail,invocationLimits,fileSource,settings,vfsPath,type ArchiveCommandsOptions } from "safe-bash-io-engine/commands/archive/internal";
import { builtInDirectContextExecutors } from "safe-bash-io-engine/internal";

export { DEFAULT_ARCHIVE_LIMITS } from "safe-bash-io-engine/commands/archive/internal";
export type { ArchiveCommandsOptions,ArchiveLimits,ArchiveCommandsOptions as TarCommandsOptions,ArchiveLimits as TarLimits,ZipEncryptionProfile,ZipHost } from "safe-bash-io-engine/commands/archive/internal";

export function createTarCommand(options: ArchiveCommandsOptions = {}): CommandDefinition {
  const configured = settings(options);
  const def: CommandDefinition = { name: "tar", description: "Stream USTAR/PAX archives through the virtual filesystem", execute: async (original) => {
    const limits = invocationLimits(configured, original);
    original.signal.throwIfAborted();
    const controller = new AbortController();
    const signal = AbortSignal.any([original.signal, controller.signal]);
    const fs = scopeFuseFileSystem(original.fs, () => {}, signal);
    const cleanups: Array<() => void | Promise<void>> = [];
    let closing: Promise<void> | undefined;
    const cleanup = (): Promise<void> => {
      controller.abort(new Error("tar command finished"));
      return closing ??= Promise.resolve().then(async () => {
        let failure: { reason: unknown } | undefined;
        for (const close of cleanups.reverse()) {
          try { await close(); } catch (reason) { failure ??= { reason }; }
        }
        try { await fs.destroy(); } catch (reason) { failure ??= { reason }; }
        if (failure) throw failure.reason;
      });
    };
    original.registerCleanup?.(cleanup);
    const registerCleanup: NonNullable<CommandContext["registerCleanup"]> = close => { cleanups.push(close); };
    const outputBudget = original.registerCleanup && filesystemOutputBudgets.get(original.registerCleanup);
    if (outputBudget) filesystemOutputBudgets.set(registerCleanup, outputBudget);
    try { return await withArchiveInputByteBudget(async context => {
    try {
      const parsed = await parseOptions(context, limits);
      if (parsed === "help") {
        await writeBytes(context.stdout, encodeBytes(TAR_HELP_TEXT), signal);
        return { exitCode: 0 };
      }
      const budget = new Budget(context, limits);
      if (parsed.mode === "d") return { exitCode: await compareArchive(context, parsed, budget) };
      if (parsed.mode === "r" || parsed.mode === "u" || parsed.mode === "delete" || parsed.mode === "A") {
        await mutateArchive(context, parsed, budget);
        return { exitCode: parsed.verify ? await compareArchive(context, { ...parsed, mode: "d", operands: [] }, new Budget(context, limits)) : 0 };
      }
      if (parsed.mode === "c") {
        const prepared = await manifest(context, parsed, budget);
        const incremental = parsed.incremental ? await prepareIncremental(context, parsed, budget, prepared.entries) : undefined;
        let source: ByteSource = createArchive(context, incremental?.entries ?? prepared.entries, parsed, budget, undefined, () => { prepared.missingMembers = true; });
        if (!parsed.volumes) source = recorded(source, parsed, budget);
        source = bounded(source, limits.maxArchiveBytes, signal, limits.chunkSize);
        if (parsed.compression) source = compressed(source, false, signal, limits, parsed.compression, parsed.compressionOptions);
        if (parsed.volumes) await writeVolumes(context, parsed, budget, source, prepared.entries);
        else if (prepared.output) {
          if (!fs.publish) fail("filesystem does not support atomic archive publication");
          if (prepared.outputStat && !prepared.outputStat.attr.revision) fail("filesystem lacks output archive revision");
          const parent = await resolveFuseParent(fs, prepared.output, { signal });
          try {
            const counted = async function* (): ByteSource {
              let buffer = new Uint8Array(limits.chunkSize), used = 0;
              for await (const bytes of source) {
                await writeFileOutput(context, bytes, async () => {});
                for (let offset = 0; offset < bytes.length;) {
                  const length = Math.min(bytes.length - offset, buffer.length - used);
                  buffer.set(bytes.subarray(offset, offset + length), used);
                  used += length;
                  offset += length;
                  if (used === buffer.length) {
                    yield buffer;
                    buffer = new Uint8Array(limits.chunkSize);
                    used = 0;
                  }
                }
              }
              if (used) yield buffer.subarray(0, used);
            };
            const current = parsed.backup && prepared.outputStat ? await resolveFusePath(fs, prepared.output, { signal, followFinal: false }) : undefined;
            const backup = current ? await prepareCopyBackup(context, prepared.output, current, parsed.backup!,
              (ctx, directory) => readDirectory(ctx.fs, directory, { signal, ...(ctx.memoryBudget ? { memoryBudget: ctx.memoryBudget } : {}), ...(Number.isFinite(limits.maxMembers) ? { maxEntries: limits.maxMembers } : {}) }), prepared.entries.map(source => ({ ino: source.ino, attr: source.stat }))) : undefined;
            const published = await fs.publish(parent.ino, parent.name, counted(), { ...(backup?.options ?? {}), signal, expected: prepared.outputStat?.attr.revision ?? null, maxBytes: limits.maxArchiveBytes, ...(prepared.outputStat?.attr.mode === undefined ? {} : { mode: prepared.outputStat.attr.mode & 0o7777 }) });
            await fs.forget(published.ino, 1);
          } finally { await parent.forget(); }
        } else {
          for await (const chunk of readBytes(source, signal)) await writeBytes(context.stdout, chunk, signal);
        }
        if (parsed.verify) {
          const status = await compareArchive(context, { ...parsed, mode: "d", operands: [], cwd: context.cwd, verbose: false }, new Budget(context, limits), prepared.entries);
          if (status !== 0) return { exitCode: status };
        }
        if (prepared.missingMembers && !parsed.ignoreFailedRead) {
          await budget.output("tar: Exiting with failure status due to previous errors\n", true);
          return { exitCode: 2 };
        }
        if (!prepared.missingMembers) await incremental?.commit();
      } else {
        let source = bounded(parsed.volumes ? readVolumes(context, parsed, budget) : parsed.archive === "-" ? context.stdin : fileSource(context, vfsPath(context.cwd, parsed.archive), limits), limits.maxArchiveBytes, signal, limits.chunkSize);
        source = parsed.compression ? compressed(source, true, signal, limits, parsed.compression, parsed.compressionOptions) : autodetected(source, signal, limits);
        await readArchive(context, source, parsed, budget);
      }
      return { exitCode: 0 };
    } catch (error) {
      original.signal.throwIfAborted();
      const message = escapeText(display((publicDiagnosticMessage(error, original.onInternalError)).slice(0, 1024)), "diagnostic");
      await writeBytes(original.stderr, encodeBytes(`tar: ${message}\n`).subarray(0, limits.maxDiagnosticBytes), original.signal);
      return { exitCode: 2 };
    }
    })({ ...original, fs, signal, registerCleanup });
    } finally { await cleanup(); }
  } };
  if (options.limits === undefined && options.zipHost === undefined) builtInDirectContextExecutors.add(def.execute);
  return def;
}

const TAR_HELP_TEXT = `Usage: tar [OPTION]... [FILE]...
Create, read or modify USTAR/PAX archives in the virtual filesystem.

  -c, --create             Create an archive
  -t, --list               List archive members
  -x, --extract, --get      Extract archive members
  -O, --to-stdout          Extract file contents to standard output
  -r, --append             Append files to an uncompressed archive
  -u, --update             Append files newer than archived members
  -d, --compare, --diff    Compare archive members with filesystem entries
      --delete            Delete selected archive members
  -A, --catenate, --concatenate Append archives to an uncompressed archive
  -f, --file=ARCHIVE        Use ARCHIVE (default - for standard input/output)
  -z, --gzip               Use gzip compression
  -j, --bzip2              Use bzip2 compression
  -J, --xz                 Use xz compression
  -Z, --compress           Use Unix compress (LZW)
      --zstd, --lzip, --lzma, --lzop Select a built-in codec
  -I, --use-compress-program=CODEC Built-in codec and supported tuning options
  -a, --auto-compress      Select output compression by archive suffix
  -b, --blocking-factor=N  Use N 512-byte blocks per output record (default 20)
      --record-size=SIZE  Set output record bytes (multiple of 512; K/M/G suffixes)
  -B, --read-full-records  Join short reads (always enabled for VFS streams)
      --ignore-failed-read Warn instead of failing for source read errors
  -i, --ignore-zeros       Read past zero blocks, including concatenated archives
  -n, --seek               Accept seekable input; VFS reads remain sequential
      --no-seek           Read sequentially
      --force-local       Treat archive names as local VFS paths (always enabled)
      --utc               Show UTC timestamps; implies verbose listing
      --quoting-style=STYLE Display literal, escape (default), shell, c, or locale quoting
      --totals            Report archive bytes read or written to stderr
  -S, --sparse             Omit zero blocks in GNU/PAX file payloads
  -W, --verify             Read back and compare a written uncompressed archive
  -N, --newer=DATE         Select files with newer modification or change times
      --newer-mtime=DATE  Select files with newer modification times
      --one-file-system  Do not descend across source filesystem boundaries
  -g, --listed-incremental=FILE Use a GNU version 2 backup snapshot
  -G, --incremental       Create or restore GNU incremental directory records
      --level=0          Start a new full listed-incremental backup
  -M, --multi-volume      Use explicitly named GNU volumes (repeat -f)
  -L, --tape-length=NUM   Limit each output volume to NUM KiB; implies -M
  -v, --verbose            List processed members
  -C, --directory=DIR      Change directory for subsequent operands
  -T, --files-from=FILE    Read filenames from FILE (- for standard input)
      --null              Read NUL-delimited filenames; implies verbatim names
      --no-null           Read newline-delimited filenames
      --verbatim-files-from Treat file-list entries as literal filenames
      --no-verbatim-files-from Enable supported file-list directory options
      --exclude=PATTERN   Exclude paths from subsequent sources
      --exclude-caches    Keep cache directories and tags, omit other contents
      --ignore-failed-read Warn instead of failing for source read errors
      --no-recursion      Archive subsequent directories without their contents
      --recursion         Recurse into subsequent directories (default)
      --sort=ORDER        Order directory children by name or none (default)
  -h, --dereference       Archive symbolic-link targets during creation
  -X, --exclude-from=FILE Read newline-delimited exclusion patterns
      --wildcards         Treat subsequent selection patterns as globs
      --no-wildcards      Select literal member names (default)
      --anchored          Match subsequent patterns from the path start
      --no-anchored       Match subsequent patterns at any path component
      --ignore-case       Ignore case in subsequent selection patterns
      --no-ignore-case    Match subsequent patterns case-sensitively
      --wildcards-match-slash
                          Allow wildcards to match / (default)
      --no-wildcards-match-slash
                          Keep wildcard matches within a component
      --occurrence[=NUM]  Select only occurrence NUM of each operand (default 1)
      --one-top-level[=DIR] Extract into DIR (default: archive name without suffix)
      --strip-components=NUM Remove leading components when reading archives
      --transform=EXPR    Substitute names (s/old/new/[gixNUMrRsShH])
      --show-transformed-names Display transformed names in archive listings
      --format=FORMAT     Create gnu (default), pax, posix, ustar or v7 archives
      --mtime=DATE        Override creation mtime (@seconds or ISO/RFC date)
      --owner=NAME:ID     Override creation owner (or numeric ID)
      --group=NAME:ID     Override creation group (or numeric ID)
      --mode=MODE         Override creation permissions (octal or symbolic)
      --numeric-owner     Use numeric ownership IDs
      --full-time         Show full timestamps in verbose listings
  -m, --touch              Retain current extraction timestamps
  -p, --same-permissions   Restore all archive permission bits
      --no-same-permissions Apply virtual 022 mask to ordinary permissions
      --same-owner        Restore numeric ownership when supported
      --no-same-owner     Retain filesystem-assigned ownership
      --atime-preserve[=replace] Restore source access times after creation
      --delay-directory-restore Restore directory metadata at archive end
      --no-delay-directory-restore Restore after leaving each directory subtree
  -k, --keep-old-files     Keep existing files and report conflicts as errors
      --skip-old-files    Skip existing files without reporting errors
      --keep-newer-files  Keep regular files with equal or newer timestamps
      --backup[=CONTROL]  Save replaced files (simple, numbered, existing)
      --suffix=STRING    Set the simple-backup suffix (default ~)
      --overwrite         Replace existing entries using safe extraction checks
      --help              Display this help and exit
      --                  End options; remaining arguments are filenames

Exactly one of -c, -t, -x, -r, -u, -d, --delete or -A is required.
TAR_OPTIONS supplies quoted default options before command-line options.
Verbose listings use the shell TZ (default UTC); --utc overrides it.
When reading, supported compression is detected from archive bytes.
Examples: tar cf archive.tar file; tar tf archive.tar; tar xf archive.tar -C directory
`;

export function createTarCommands(options: ArchiveCommandsOptions = {}): readonly CommandDefinition[] { return [createTarCommand(options)]; }
export function tarCommands(options: ArchiveCommandsOptions = {}): VirtualShellPlugin {
  const commands = createTarCommands(options);
  return { name: "tar-commands", setup(host) {
    if (!options.replace) for (const command of commands) {
      if (host.commands.has(command.name)) throw new Error(`Command already registered: ${command.name}`);
    }
    for (const command of commands) host.commands.register(command, { replace: options.replace ?? false });
  } };
}
