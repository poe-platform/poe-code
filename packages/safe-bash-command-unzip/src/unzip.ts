import { iterateFuseDirectory, realpathFusePath, statFusePath, type FuseAttributes, type FuseEntry, type FuseStat, type FuseInode, type FuseRevision } from "@poe-code/safe-fs/runtime-core";
import { createZipScratchFactory } from "safe-bash-zip-engine/zip/scratch";
import { ZipMetadataMap } from "safe-bash-zip-engine/zip/metadata";
import { spoolZipSource } from "safe-bash-zip-engine/zip/safety";
import { withArchiveInputByteBudget } from "safe-bash-io-engine/commands/archive/internal";
import { Extraction } from "./unzip/safety.js";
import { collectBytes,dirname,readBytes,resolvePath,writeBytes,type CommandContext,type CommandDefinition } from "safe-bash-contracts";
import { PublicDiagnostic,UsageError,publicDiagnosticMessage } from "safe-bash-contracts/diagnostics";
import { writeFileOutput } from "safe-bash-contracts/filesystem-output";
import { createOutputOperation,type OutputOperation } from "safe-bash-contracts/output";
import { byteLength,encodeBytes } from "safe-bash-io-engine/byte-encoding";
import { Budget,checkPath,display,fail,invocationLimits,settings,text,vfsPath,type ArchiveCommandsOptions } from "safe-bash-io-engine/commands/archive/internal";
import { zipinfoDirectory, zipinfoEntry } from "./unzip/zipinfo.js";
import { Answers,parseArguments,unzipUsage } from "./unzip/arguments.js";
import { Selection } from "safe-bash-zip-engine/unzip/arguments";
import { decodeZipEntry,readZipArchive,readZipIndexedArchive,type ZipIndexedArchive,type ZipEntry } from "safe-bash-zip-engine/zip-format";
import { readZipPassword } from "safe-bash-zip-engine/zip/crypto";
import { openZipVolumes } from "safe-bash-zip-engine/zip/volumes";

// The pinned ZIP engine exposes these public diagnostics; keep sandbox and
// resource failures on the fatal path instead of treating them as bad members.
function errorCode(error: unknown): number {
  if (error instanceof UsageError) return 10;
  if (error instanceof PublicDiagnostic) {
    if (["ZIP unsupported compression method", "ZIP unsupported AES compression method", "ZIP encryption is unsupported",
      "ZIP unsupported extraction version (including ZIP64)", "ZIP unsupported LZMA extraction version"].includes(error.message)) return 81;
    if (["ZIP missing end record", "ZIP truncated or missing end of central directory"].includes(error.message)) return 9;
    if (["ZIP truncated central metadata",
      "ZIP truncated central record",
      "ZIP truncated encryption header", "ZIP truncated extra field", "ZIP truncated extra field payload"].includes(error.message)) return 51;
  }
  return 2;
}

function filtered(name: string): string {
  let output = "";
  for (const character of name) {
    const code = character.charCodeAt(0);
    output += code < 32 ? `^${String.fromCharCode(code + 64)}` : character;
  }
  return output;
}

function padded(name: string): string {
  return name + " ".repeat(Math.max(0, 22 - byteLength(name)));
}

function date(entry: ZipEntry): string {
  const modified = entry.modified;
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(modified.getMonth() + 1)}-${pad(modified.getDate())}-${modified.getFullYear()} ${pad(modified.getHours())}:${pad(modified.getMinutes())}`;
}

async function comment(bytes: Uint8Array, budget: Budget): Promise<void> {
  if (!bytes.length) return;
  const output: number[] = [];
  let length = 0;
  for (const byte of bytes) {
    if (!byte) break;
    if (byte !== 13 && byte !== 19) length += byte === 27 ? 2 : 1;
    if (length > budget.limits.maxTextBytes - budget.textBytes) fail("text output limit exceeded");
  }
  for (const byte of bytes) {
    if (!byte) break;
    if (byte === 13 || byte === 19) continue;
    if (byte === 27) output.push(94, 91);
    else output.push(byte);
  }
  if (output.length && output.at(-1) !== 10) output.push(10);
  const value = Uint8Array.from(output);
  if (value.length > budget.limits.maxTextBytes - budget.textBytes) fail("text output limit exceeded");
  budget.textBytes += value.length;
  await writeBytes(budget.context.stdout, value, budget.context.signal);
}

export function createUnzipCommand(options: ArchiveCommandsOptions = {}): CommandDefinition {
  const configured = settings(options);
  return { name: "unzip", description: "List, stream or safely extract ZIP archives in the virtual filesystem", execute: withArchiveInputByteBudget(async (original) => {
    const limits = invocationLimits(configured, original);
    original.signal.throwIfAborted();
    const controller = new AbortController();
    const context: CommandContext = { ...original, signal: AbortSignal.any([original.signal, controller.signal]) };
    let extraction = new Extraction(context, limits);
    let archiveInput: Awaited<ReturnType<typeof openZipVolumes>> | undefined;
    let output: OutputOperation | undefined;
    let scratch: ReturnType<typeof createZipScratchFactory> | undefined;
    let indexed: ZipIndexedArchive | undefined;
    let answers: Answers | undefined;
    let closing: Promise<void> | undefined;
    const close = () => closing ??= (async () => {
      controller.abort(new Error("unzip command closed"));
      await Promise.all([extraction.close(), output?.close(), archiveInput?.close(), indexed?.close(), scratch?.close()]);
      await answers?.close().catch(() => {});
    })();
    original.registerCleanup?.(close);
    const budget = new Budget(context, limits);
    try {
      const parsed = parseArguments(context, limits);
      if ("information" in parsed) {
        await budget.output(parsed.information === "version"
          ? "Safe Bash UnZip (Info-ZIP UnZip 6.0 compatible interface)\nJavaScript runtime; virtual filesystem with bounded archive, entry and output budgets.\nSupported methods: STORE, DEFLATE, shrink, implode, Deflate64, BZIP2, LZMA.\nZIP64, split archives and encrypted entries use the configured ZIP engine.\n"
          : `${parsed.information === "zipinfo" ? "Safe Bash ZipInfo\n" : "Safe Bash UnZip\n"}${unzipUsage}\n  -h  help     -v  version/build information (without an archive)\n  -Z  ZipInfo: -1/-2 names, -s short (default), -m medium, -l long, -v verbose\n      -h header, -t totals, -z archive comment, -T sortable timestamps\n`);
        return { exitCode: 0 };
      }
      if (parsed.neverOverwrite && parsed.overwrite) await budget.output("caution:  both -n and -o specified; ignoring -o\n", true);
      if (parsed.pipe) output = createOutputOperation(context, context.stdout);
      if (parsed.pipe && parsed.destination !== undefined) await budget.output("caution:  not extracting; -d ignored\n", true);
      const archives = async function* () {
        const slash = parsed.archive.lastIndexOf("/");
        const directory = slash < 0 ? "." : parsed.archive.slice(0, slash) || "/";
        const filename = parsed.archive.slice(slash + 1);
        let matched = false;
        if (["*", "?", "["].some(character => filename.includes(character))) {
          const selection = new Selection([filename], limits, context.signal);
          const path = vfsPath(context.cwd, directory);
          const parent = await extraction.stat(path, true);
          if (parent?.attr.type === "directory") {
            let visited = 0;
            for await (const entry of iterateFuseDirectory(context.fs, path, { signal: context.signal })) {
              context.signal.throwIfAborted();
              if (++visited > limits.maxMembers) fail("archive directory entry limit exceeded");
              const name = text(entry.name);
              checkPath(name, limits);
              if (name === "." || name === ".." || !await selection.matches(name, true)) continue;
              matched = true;
              yield slash < 0 ? name : `${parsed.archive.slice(0, slash + 1)}${name}`;
            }
          }
        }
        if (!matched) yield parsed.archive;
      };
      let actualTotal = 0;
      let resultCode = 0;
      for await (const archiveName of archives()) {
        let archive = archiveName;
        const processArchive = async () => {
          const selection = new Selection(parsed.patterns, limits, context.signal, { caseInsensitive: parsed.caseInsensitive });
          const exclusions = new Selection(parsed.exclusions, limits, context.signal, { caseInsensitive: parsed.caseInsensitive });
          let archiveStat: FuseEntry | undefined;
          let archivePath: string;
          if (archive === "-") {
            const spool = await extraction.operation(() => spoolZipSource({ context, limits, operation: action => extraction.operation(async () => action()) }, context.cwd, extraction.source(context.stdin), limits.maxArchiveBytes));
            archivePath = "-";
            archiveStat = spool.stat;
            archiveInput = { source: spool.source, paths: [], volumes: [], close: spool.close };
            if ((!parsed.pipe || parsed.pipeHeaders) && !parsed.zipinfo && !parsed.timestamp && !parsed.quiet) await budget.output(`Archive:  -\n`);
          } else {
            for (const candidate of [archive, `${archive}.zip`, `${archive}.ZIP`]) {
              checkPath(candidate, limits);
              const candidateStat = await extraction.stat(vfsPath(context.cwd, candidate));
              if (candidateStat) { archive = candidate; archiveStat = candidateStat; break; }
            }
            if (!archiveStat) {
              if (!parsed.pipe) await budget.output(`unzip:  cannot find or open ${archive}, ${archive}.zip or ${archive}.ZIP.\n`, true);
              return { exitCode: 9 };
            }
            archivePath = await extraction.operation(() => realpathFusePath(context.fs, vfsPath(context.cwd, archive), { signal: context.signal }));
            archiveStat = await extraction.stat(archivePath, true);
            if (!archiveStat) {
              if (!parsed.pipe) await budget.output(`unzip:  cannot find or open ${archive}, ${archive}.zip or ${archive}.ZIP.\n`, true);
              return { exitCode: 9 };
            }
            if (archiveStat.attr.type !== "file") fail("input archive is not a regular file");
            if (archiveStat.attr.size < 0n || archiveStat.attr.size > BigInt(Number.MAX_SAFE_INTEGER) || Number(archiveStat.attr.size) > limits.maxArchiveBytes) fail("archive byte limit exceeded");
            if ((!parsed.pipe || parsed.pipeHeaders) && !parsed.zipinfo && !parsed.timestamp && !parsed.quiet) await budget.output(`Archive:  ${filtered(archive)}\n`);
            archiveInput = await extraction.operation(() => openZipVolumes({ context, limits, operation: action => extraction.operation(async () => action()) }, archivePath, options.zipHost));
          }
          extraction.inputVolumes = archiveInput.volumes;
          extraction.retain(archiveStat);
          const scope = { context, limits, operation: <T>(action: () => Promise<T> | T) => extraction.operation(async () => action()) };
          if (context.fs.createAnonymous && context.fs.write
            && (await extraction.operation(() => statFusePath(context.fs, context.cwd, { signal: context.signal }))).anonymousFiles === true) {
            scratch = createZipScratchFactory(scope, context.cwd);
          }
          const profile = { retain: parsed.list || parsed.zipinfo || parsed.archiveComment || parsed.timestamp, allowUnreferencedData: true, ...(archiveInput.disks ? { disks: archiveInput.disks } : { prefix: true }),
            grow: parsed.zipinfo && parsed.zipinfoFormat === "v",
            ...(parsed.unicode ? { unicode: parsed.unicode === 1 ? "escape" as const : "ignore" as const } : {}),
          };
          const zip = scratch
            ? indexed = await readZipIndexedArchive(archiveInput.source, limits, context.signal, scratch, profile)
            : await readZipArchive(archiveInput.source, limits, context.signal, profile);
          if (parsed.archiveComment || (!parsed.pipe || parsed.pipeHeaders) && !parsed.zipinfo && !parsed.timestamp && !parsed.quiet) await comment(zip.comment, budget);
          if (parsed.archiveComment) return { exitCode: 0 };
          const displacement = zip.endRecord!.offset - zip.endRecord!.expectedOffset;
          if (displacement) {
            await budget.output(`warning [${filtered(archive)}]:  ${displacement} extra bytes at beginning or within zipfile\n  (attempting to process anyway)\n`, !parsed.test);
            resultCode = Math.max(resultCode, 1);
          }
          if (!zip.entries.length) {
            await budget.output(`warning [${filtered(archive)}]:  zipfile is empty\n`, true);
            return { exitCode: 1 };
          }
          if (parsed.timestamp) {
            if (archivePath === "-") fail("archive timestamp mode requires a named archive");
            let modified: Date | undefined;
            for await (const entry of zip.entries) {
              await budget.member(entry.size);
              if (!modified || entry.modified > modified) modified = entry.modified;
            }
            if (!context.fs.setattr || !archiveStat.attr.revision) fail("archive timestamp update requires atomic metadata support");
            await extraction.operation(() => context.fs.setattr!(archiveStat.ino, { mtimeNs: BigInt(modified!.getTime()) * 1_000_000n }, undefined, { signal: context.signal, expected: archiveStat.attr.revision! }));
            if (!parsed.quiet) await budget.output(`Updated time stamp for ${filtered(archive)}.\n`);
            return { exitCode: 0 };
          }
          if (parsed.zipinfo) {
            if (parsed.zipinfoHeader) await budget.output(`Archive:  ${filtered(archive)}\n`);
            if (parsed.zipinfoFormat === "v") {
              if (zip.comment.length) {
                await budget.output(`The zipfile comment is ${zip.comment.length} bytes long and contains the following text:\n======================== zipfile comment begins ==========================\n`);
                await comment(zip.comment, budget);
                await budget.output("========================= zipfile comment ends ===========================\n");
              } else await budget.output("There is no zipfile comment.\n");
              await budget.output(zipinfoDirectory(zip.endRecord!, archiveInput.source.size, zip.entries.length));
            } else {
              if (parsed.zipinfoComment) await comment(zip.comment, budget);
              if (parsed.zipinfoHeader) await budget.output(`Zip file size: ${archiveInput.source.size} bytes, number of entries: ${zip.entries.length}\n`);
            }
            let selected = 0, total = 0, compressed = 0, index = 0;
            for await (const entry of zip.entries) {
              index++;
              await budget.member(entry.size);
              checkPath(entry.name, limits);
              if (!await selection.matches(entry.name, true)) continue;
              if (parsed.exclusions.length && await exclusions.matches(entry.name, true)) continue;
              await budget.output(zipinfoEntry(entry, filtered(entry.name), parsed.zipinfoFormat, parsed.zipinfoTime, index));
              if (parsed.zipinfoFormat === "v") {
                if (entry.comment?.length) await comment(entry.comment, budget);
                else await budget.output("  There is no file comment.\n");
              }
              selected++;
              total += entry.size;
              compressed += (entry.compressedSize ?? entry.data.length) - ((entry.flags ?? 0) & 1 ? 12 : 0);
            }
            for (let index = 0; index < parsed.patterns.length; index++) if (!selection.matched.has(index)) {
              await budget.output(`caution: filename not matched:  ${filtered(parsed.patterns[index]!)}\n`, true);
            }
            for (let index = 0; index < parsed.exclusions.length; index++) if (!exclusions.matched.has(index)) {
              await budget.output(`caution: excluded filename not matched:  ${filtered(parsed.exclusions[index]!)}\n`, true);
            }
            if (parsed.zipinfoTotals) await budget.output(`${selected} ${selected === 1 ? "file" : "files"}, ${total} bytes uncompressed, ${compressed} bytes compressed:  ${(total ? 100 * (total - compressed) / total : 0).toFixed(1)}%\n`);
            return { exitCode: selected ? 0 : 11 };
          }
          if (parsed.list && parsed.quiet < 2) await budget.output(parsed.verbose
            ? " Length   Method    Size  Cmpr    Date    Time   CRC-32   Name\n--------  ------  ------- ---- ---------- ----- --------  ----\n"
            : "  Length      Date    Time    Name\n---------  ---------- -----   ----\n");
          const rootRaw = parsed.destination === undefined ? context.cwd : vfsPath(context.cwd, parsed.destination);
          const root = parsed.list || parsed.pipe || parsed.test ? resolvePath(rootRaw) : await extraction.directory(rootRaw, true);
          if (!parsed.list && !parsed.pipe && !parsed.test) answers = new Answers(extraction.source(context.stdin), limits, context.signal);
          let overwrite: "ask" | "all" | "none" = parsed.backup ? "all" : parsed.neverOverwrite ? "none" : parsed.overwrite ? "all" : "ask";
          let exitCode = 0;
          let selected = 0;
          let badPasswords = 0;
          let badChecksum = false;
          let total = 0;
          let compressedTotal = 0;
          let password = parsed.password;
          const payload = async function* (entry: ZipEntry) {
            let actual = 0;
            const signal = output?.signal ?? context.signal;
            if (entry.flags! & 1) {
              // A matching header byte does not authenticate the member. Verify
              // each candidate completely before retaining a password or output.
              for (let attempt = password !== undefined && parsed.password === undefined ? -1 : 0; attempt < 3; attempt++) {
                if (password === undefined) password = await extraction.operation(() => readZipPassword(options.zipHost, limits.maxArgumentBytes, signal, false));
                try {
                  const stage = async function* (source: import("safe-bash-contracts").ByteSource) {
                    const verified = await extraction.operation(() => spoolZipSource({ context, limits, operation: action => extraction.operation(async () => action()) }, context.cwd, source, Math.min(limits.maxEntryBytes, limits.maxTotalBytes - actualTotal)));
                    try {
                      actualTotal += verified.source.size;
                      for (let offset = 0; offset < verified.source.size;) {
                        const chunk = await verified.source.read(offset, Math.min(limits.chunkSize, verified.source.size - offset));
                        if (!chunk.length) fail("ZIP truncated authenticated staging");
                        offset += chunk.length;
                        yield chunk;
                      }
                    } finally { await verified.close(); }
                  };
                  yield* decodeZipEntry(entry, limits, signal, password, stage);
                  return;
                } catch (error) {
                  signal.throwIfAborted();
                  if (parsed.password !== undefined || !(error instanceof PublicDiagnostic) || error.message !== "ZIP incorrect password") throw error;
                  password = undefined;
                }
              }
              fail("ZIP incorrect password");
            }
            for await (const chunk of readBytes(decodeZipEntry(entry, limits, signal, password), signal)) {
              if (chunk.length > limits.maxEntryBytes - actual || chunk.length > limits.maxTotalBytes - actualTotal) fail("actual decompressed byte limit exceeded");
              actual += chunk.length; actualTotal += chunk.length;
              yield chunk;
            }
          };
          type StoredStat = { attr: Omit<FuseStat, "revision">; authority: number };
          const authorities: Array<{ ino: FuseInode; revision?: FuseRevision }> = [];
          const storeStat = (stat: FuseEntry): StoredStat => {
            extraction.retain(stat);
            const { revision, ...attr } = stat.attr;
            const authority = authorities.length;
            authorities.push({ ino: stat.ino, ...(revision === undefined ? {} : { revision }) });
            return { attr, authority };
          };
          const restoreStat = (stat: StoredStat): FuseEntry => {
            const { ino, revision } = authorities[stat.authority]!;
            return { ino, attr: { ...stat.attr, ...(revision === undefined ? {} : { revision }) } };
          };
          const attributes = (entry: ZipEntry): FuseAttributes => ({
            mode: entry.mode & 0o777,
            ...(parsed.skipTimes >= (entry.directory ? 1 : 2) ? {} : {
              mtimeNs: BigInt(entry.modified.getTime()) * 1_000_000n,
              atimeNs: BigInt((entry.accessed ?? entry.modified).getTime()) * 1_000_000n,
            }),
            ...(parsed.ownership && entry.uid !== undefined ? { uid: entry.uid } : {}),
            ...(parsed.ownership && entry.gid !== undefined ? { gid: entry.gid } : {}),
          });
          const converted = async function* (entry: ZipEntry) {
            const convert = !entry.symlink && (parsed.textMode === 2 || parsed.textMode === 1 && Boolean((entry.internalAttributes ?? 0) & 1));
            let carriageReturn = false;
            for await (const chunk of payload(entry)) {
              if (!convert) { yield chunk; continue; }
              const bytes = new Uint8Array(chunk.length);
              let size = 0;
              for (const byte of chunk) {
                if (byte === 13) bytes[size++] = 10;
                else if (byte !== 26 && (byte !== 10 || !carriageReturn)) bytes[size++] = byte;
                carriageReturn = byte === 13;
              }
              if (size) yield bytes.subarray(0, size);
            }
          };
          const progress = (entry: ZipEntry, name: string) => `${entry.method === 0 ? " extracting" : "  inflating"}: ${padded(filtered(name))}${parsed.textMode === 1 ? (entry.internalAttributes ?? 0) & 1 ? "  [text]  " : "  [binary]" : "  "}\n`;
          const backup = parsed.backup ? parsed.overwrite && !parsed.neverOverwrite ? "replace" as const : "number" as const : undefined;
          type Link = { path: string; shown: string; target: string; existing: StoredStat | undefined; parent: StoredStat; attributes: FuseAttributes };
          type Directory = { path: string; identity: StoredStat; parent: StoredStat; attributes: FuseAttributes };
          const links = scratch ? new ZipMetadataMap<Link>(scratch, context.signal) : new Map<string, Link>();
          const directories = scratch ? new ZipMetadataMap<Directory>(scratch, context.signal) : new Map<string, Directory>();
          for await (const entry of zip.entries) {
            const host = (entry.versionMadeBy ?? 0) >>> 8;
            if (parsed.lowercase > 1 || parsed.lowercase === 1 && [0, 2, 4, 9, 10, 15, 17].includes(host)) entry.name = entry.name.toLowerCase();
            await budget.member(entry.size);
            checkPath(entry.name, limits);
            if (!await selection.matches(entry.name, true)) continue;
            if (parsed.exclusions.length && await exclusions.matches(entry.name, true)) continue;
            selected++; total += entry.size;
            let failed = false;
            try {
              if (parsed.test) {
                for await (const chunk of payload(entry)) { if (chunk.length) context.signal.throwIfAborted(); }
                if (!parsed.quiet) await budget.output(`    testing: ${padded(filtered(entry.name))}   OK\n`);
                continue;
              }
              if (parsed.pipe) {
                if (parsed.pipeHeaders && !parsed.quiet) await budget.output(progress(entry, entry.name));
                for await (const chunk of converted(entry)) await output!.output.write(chunk);
                if (parsed.pipeHeaders && !parsed.quiet) await budget.output("\n");
                continue;
              }
              if (parsed.list) {
                const size = (entry.compressedSize ?? entry.data.length) - (entry.flags! & 1 && !entry.aes ? 12 : 0);
                compressedTotal += size;
                const method = entry.method === 0 ? "Stored" : entry.method === 1 ? "Shrunk" : entry.method === 6 ? "Implode" : entry.method === 9 ? `Def64${"NXFS"[(entry.flags! >>> 1) & 3]}` : entry.method === 8 ? `Defl:${"NXFS"[(entry.flags! >>> 1) & 3]}` : entry.method === 12 ? "BZip2" : entry.method === 14 ? "LZMA" : `m${entry.method}`;
                const ratio = entry.size ? Math.round(100 * (entry.size - size) / entry.size) : 0;
                await budget.output(parsed.verbose
                  ? `${String(entry.size).padStart(8)}  ${method.padEnd(6)} ${String(size).padStart(8)} ${String(ratio).padStart(3)}% ${date(entry)} ${entry.crc32.toString(16).padStart(8, "0")}  ${filtered(entry.name)}\n`
                  : `${String(entry.size).padStart(9)}  ${date(entry)}   ${filtered(entry.name)}\n`);
                if (entry.comment) await comment(entry.comment, budget);
                continue;
              }
              let path = extraction.member(root, entry.name);
              const fileType = entry.mode & 0o170000;
              if (fileType && fileType !== 0o100000 && fileType !== 0o040000 && fileType !== 0o120000 && fileType !== 0o010000) fail("unsupported special ZIP entry");
              if (path === root && !entry.directory) fail("entry would replace extraction root");
              if (parsed.junkPaths && entry.directory) continue;
              const name = parsed.junkPaths ? entry.name.split("/").at(-1)! : entry.name;
              if (parsed.junkPaths) path = extraction.member(root, name);
              if (path === root && !entry.directory) fail("entry would replace extraction root");
              let shown = parsed.destination === undefined ? name : `${parsed.destination.endsWith("/") ? parsed.destination : `${parsed.destination}/`}${name}`;
              if (parsed.freshen && !await extraction.stat(path)) continue;
              await extraction.parents(root, path, true);
              if (entry.directory) {
                if (entry.size) fail("directory has nonempty payload");
                for await (const chunk of payload(entry)) {
                  await writeFileOutput(context, chunk, async () => { if (chunk.length) fail("directory has nonempty payload"); });
                }
                const parent = (await extraction.stat(dirname(path)))!;
                const existing = await extraction.stat(path);
                let identity = existing;
                if (existing && existing.attr.type !== "directory") fail("directory destination is not a directory");
                if (!existing) {
                  identity = await extraction.createDirectory(path, parent);
                  if (!parsed.quiet) await budget.output(`   creating: ${filtered(shown)}\n`);
                }
                if (!identity || identity.attr.type !== "directory") fail("directory changed during creation");
                await directories.set(String(directories.size), { path, attributes: attributes(entry), identity: storeStat(identity), parent: storeStat(parent) });
                continue;
              }
              let parent = (await extraction.stat(dirname(path)))!;
              let existing = await extraction.destination(path, archivePath, archiveStat);
              if (parsed.update && existing) {
                if (existing.attr.mtimeNs === undefined) fail("filesystem lacks modification time required for update");
                const mtime = existing.attr.mtimeNs;
                const seconds = Number(mtime / 1_000_000_000n) - (mtime % 1_000_000_000n < 0n ? 1 : 0);
                const modified = entry.extendedTimestamp ? seconds * 1000 : Math.ceil(seconds / 2) * 2000;
                if (modified >= entry.modified.getTime()) continue;
              }
              let skip = false;
              let prompting = 0;
              while (existing && overwrite !== "all") {
                if (overwrite === "none") { skip = true; break; }
                if (++prompting > limits.maxMembers) fail("overwrite prompt work limit exceeded");
                await budget.output(`replace ${filtered(shown)}? [y]es, [n]o, [A]ll, [N]one, [r]ename: `, true);
                const answer = await answers!.read();
                if (answer === undefined) {
                  await budget.output(' NULL\n(EOF or read error, treating as "[N]one" ...)\n', true);
                  overwrite = "none"; exitCode = 1; skip = true; break;
                }
                const choice = answer[0];
                if (choice === "A") { overwrite = "all"; break; }
                if (choice === "y" || choice === "Y") break;
                if (choice === "n" || choice === "N") { if (choice === "N") overwrite = "none"; skip = true; break; }
                if (choice === "r" || choice === "R") {
                  let renamed = "";
                  while (!renamed) {
                    await budget.output("new name: ", true);
                    const value = await answers!.read(limits.maxPathBytes);
                    if (value === undefined) fail("EOF while reading replacement name");
                    renamed = value.endsWith("\n") ? value.slice(0, -1) : value;
                  }
                  path = extraction.member(root, renamed);
                  shown = parsed.destination === undefined ? renamed : `${parsed.destination.endsWith("/") ? parsed.destination : `${parsed.destination}/`}${renamed}`;
                  await extraction.parents(root, path, true);
                  parent = (await extraction.stat(dirname(path)))!;
                  existing = await extraction.destination(path, archivePath, archiveStat);
                  continue;
                }
                const response = choice === "\n" || choice === "\r" ? "{ENTER}" : answer.endsWith("\n") ? answer.slice(0, -1) : answer;
                await budget.output(`error:  invalid response [${response}]\n`, true);
              }
              if (skip) continue;
              if (entry.symlink) {
                const bytes = await collectBytes(payload(entry), { maxBytes: limits.maxPathBytes, signal: context.signal });
                await writeFileOutput(context, bytes, async () => {});
                const target = text(bytes);
                await extraction.target(root, path, target);
                if (!context.fs.publishSymlink) fail("filesystem does not support symlinks");
                await links.set(String(links.size), { path, shown, target, existing: existing && storeStat(existing), parent: storeStat(parent), attributes: attributes(entry) });
                if (!parsed.quiet) await budget.output(`    linking: ${padded(filtered(shown))}  -> ${filtered(target)} \n`);
              } else {
                await extraction.publish(root, path, converted(entry), existing, parent, attributes(entry), undefined, backup);
                if (!parsed.quiet) await budget.output(progress(entry, shown));
              }
            } catch (error) {
              failed = true;
              context.signal.throwIfAborted();
              if (!(error instanceof PublicDiagnostic)) throw error;
              if (error.message === "ZIP incorrect password") {
                badPasswords++;
                await budget.output(`skipping: ${filtered(entry.name)}  incorrect password\n`, true);
                failed = false;
              } else if (error.message === "ZIP CRC32 mismatch") {
                badChecksum = true;
                await budget.output(`unzip: ${filtered(entry.name)}: ${error.message}\n`, true);
              } else throw error;
            } finally { if (failed) await extraction.release().catch(() => {}); else await extraction.release(); }
          }
          if (parsed.list) {
            if (parsed.quiet < 2) await budget.output(parsed.verbose
            ? `--------          -------  ---                            -------\n${String(total).padStart(8)}         ${String(compressedTotal).padStart(8)} ${String(total ? Math.round(100 * (total - compressedTotal) / total) : 0).padStart(3)}%                            ${selected} file${selected === 1 ? "" : "s"}\n`
            : `---------                     -------\n${String(total).padStart(9)}                     ${selected} file${selected === 1 ? "" : "s"}\n`);
          } else {
            if (links.size && !parsed.quiet) await budget.output("finishing deferred symbolic links:\n");
            for await (const link of links.values()) {
              let failed = false;
              try {
              await extraction.parents(root, link.path, false);
              await extraction.target(root, link.path, link.target);
              await extraction.destination(link.path, archivePath, archiveStat);
              await extraction.publish(root, link.path, [], link.existing && restoreStat(link.existing), restoreStat(link.parent), link.attributes, link.target, backup);
              if (!parsed.quiet) await budget.output(`  ${padded(filtered(link.shown))} -> ${filtered(link.target)}\n`);
              } catch (error) { failed = true; throw error; }
              finally { if (failed) await extraction.release().catch(() => {}); else await extraction.release(); }
            }
            for (let ordinal = directories.size - 1; ordinal >= 0; ordinal--) {
              const directory = (await directories.get(String(ordinal)))!;
              let failed = false;
              try { await extraction.metadata(root, directory.path, restoreStat(directory.identity), restoreStat(directory.parent), directory.attributes); }
              catch (error) { failed = true; throw error; }
              finally { if (failed) await extraction.release().catch(() => {}); else await extraction.release(); }
            }
          }
          for (let index = 0; !parsed.list && index < parsed.patterns.length; index++) if (!selection.matched.has(index)) {
            await budget.output(`caution: filename not matched:  ${filtered(parsed.patterns[index]!)}\n`, !parsed.test);
            exitCode = 11;
          }
          const memberResultCode = badChecksum ? 2 : badPasswords ? badPasswords === selected ? 82 : 1 : selected ? exitCode : 11;
          for (let index = 0; !parsed.list && index < parsed.exclusions.length; index++) if (!exclusions.matched.has(index)) {
            await budget.output(`caution: excluded filename not matched:  ${filtered(parsed.exclusions[index]!)}\n`, !parsed.test);
          }
          if (parsed.test && parsed.quiet < 2) await budget.output(!selected && !exitCode
            ? `Caution:  zero files tested in ${filtered(archive)}.\n`
            : memberResultCode ? `At least one error was detected in ${filtered(archive)}.\n`
            : parsed.patterns.length || parsed.exclusions.length
              ? `No errors detected in ${filtered(archive)} for the ${selected} file${selected === 1 ? "" : "s"} tested.\n`
              : `No errors detected in compressed data of ${filtered(archive)}.\n`);
          return { exitCode: memberResultCode };
        };
        try {
          const result = await processArchive();
          resultCode = Math.max(resultCode, result.exitCode);
        } catch (error) {
          context.signal.throwIfAborted();
          const code = errorCode(error);
          if (code === 9) {
            await budget.output((`[${filtered(archive)}]\n`
              + "  End-of-central-directory signature not found.  Either this file is not\n"
              + "  a zipfile, or it constitutes one disk of a multi-part archive.  In the\n"
              + "  latter case the central directory and zipfile comment will be found on\n"
              + "  the last disk(s) of this archive.\n").slice(0, limits.maxDiagnosticBytes), true);
          } else {
            await budget.output(`unzip: ${display(publicDiagnosticMessage(error, context.onInternalError).slice(0, limits.maxDiagnosticBytes))}\n`, true);
          }
          resultCode = Math.max(resultCode, code);
        } finally {
          await Promise.all([extraction.close(), archiveInput?.close(), indexed?.close(), scratch?.close()]);
          await answers?.close();
          archiveInput = undefined; indexed = undefined; scratch = undefined; answers = undefined;
          extraction = new Extraction(context, limits);
        }
      }
      return { exitCode: resultCode };
    } catch (error) {
      original.signal.throwIfAborted();
      const message = display(publicDiagnosticMessage(error, original.onInternalError).slice(0, limits.maxDiagnosticBytes));
      await writeBytes(original.stderr, encodeBytes(`unzip: ${message}\n`).subarray(0, limits.maxDiagnosticBytes), original.signal);
      return { exitCode: errorCode(error) };
    } finally { await close(); }
  }) };
}
