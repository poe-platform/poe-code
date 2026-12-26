import { pathBytes } from "./paths.js";
import { utf8ByteLength, bytesFrom } from "safe-bash-byte-engine";
import { readFuseFile, scopeFuseFileSystem, FsError } from "@poe-code/safe-fs/core";
import { collectBytes, createCommandArguments, getCommandArguments, type ByteSource, type CommandContext, type CommandDefinition } from "safe-bash-contracts";
import { builtInDirectContextExecutors } from "safe-bash-contracts/runtime-control";
import { isDefaultCommandOptions } from "safe-bash-contracts/command";
import { decodeInput, fileInput, transformInput } from "./input.js";
import { Matcher, type Match } from "./matcher.js";
import { parse, SearchError, type Arguments, type SearchOptions } from "./options.js";
import { data, elapsed, Printer, stats, type Stats } from "./output.js";
import { diagnostic, Limits, lineBatches, trySyncLineBatches, OutputClosed, pathFor, type Line, type ReadState } from "./shared.js";
import { defaultFileTypes } from "./file-types.js";
import { Walker, type FileTarget } from "./walk.js";
import { RegexExecutor, RegexExecutionError, withRegexSession, type RegexSession } from "safe-bash-regex-engine/execution/portable";
import { inProcessRegexProviders } from "safe-bash-regex-engine/execution/protocol";
import { assertPathRequirements, requiredFileInput, searchRequirements } from "safe-bash-io-engine/commands/search/requirements";

const READ_WINDOW = 4;
const EMPTY_RG_LINES: readonly Line[] = Object.freeze([]);
interface InputSelection { readonly paths: readonly string[]; readonly implicit: boolean }

function selectInput(context: CommandContext, args: Arguments, options: SearchOptions): InputSelection {
  if (args.paths.length) return { paths: args.paths, implicit: false };
  if (args.mode === "files" || options.defaultInput === "cwd" || args.patternFiles.includes("-")) return { paths: ["."], implicit: true };
  const stdin = options.defaultInput === "stdin" || context.stdinIsDefault === false;
  return { paths: stdin ? ["-"] : ["."], implicit: !stdin };
}

async function patterns(context: CommandContext, args: Arguments, limits: Limits): Promise<string[]> {
  const patterns = [...args.patterns];
  for (const file of args.patternFiles) {
    if (file !== "-") await assertPathRequirements(context, searchRequirements, ["pattern-file"], [file]);
    const bytes = file === "-" ? await collectBytes(context.stdin, { maxBytes: limits.maxPatternBytes, signal: context.signal })
      : await readFuseFile(context.fs, pathFor(context, file), { signal: context.signal, ...(Number.isFinite(limits.maxPatternBytes) ? { maxBytes: limits.maxPatternBytes } : {}) });
    let text: string;
    try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
    catch { throw new SearchError(`pattern file '${file}' is not UTF-8`); }
    const lines = text.split("\n");
    if (lines.at(-1) === "") lines.pop();
    for (const line of lines) patterns.push(line.endsWith("\r") ? line.slice(0, -1) : line);
  }
  let bytes = 0;
  for (const pattern of patterns) {
    bytes += utf8ByteLength(pattern);
    if (bytes > limits.maxPatternBytes) throw new SearchError("pattern byte limit exceeded");
  }
  return patterns;
}

function relativeMatch(match: Match, offset: number): Match {
  return {
    start: match.start - offset,
    end: match.end - offset,
    ...(match.captures ? { captures: new Map([...match.captures].map(([key, span]) => [key, { start: span.start - offset, end: span.end - offset }])) } : {}),
  };
}

async function searchFile(context: CommandContext, args: Arguments, limits: Limits, matcher: Matcher, printer: Printer, target: FileTarget, stdin: ByteSource, filename: boolean, session: RegexSession, input?: ByteSource): Promise<{ found: boolean; stats: Stats }> {
  const started = args.stats || args.mode === "json" ? performance.now() : undefined;
  const totals = stats(); totals.searches = 1;
  if (!args.hasInfiniteMaxCount && args.maxCount === 0) return { found: false, stats: totals };
  const state: ReadState = { bytesRead: 0, bytesSearched: 0, binaryOffset: null, skipped: false };
  const binary = args.binary === "text" ? "text" : args.binary === "binary" || target.explicit ? "binary" : "skip";
  let source: ByteSource | Uint8Array = input ?? (target.path === "-" ? stdin : fileInput(context, target.path, limits));
  source = decodeInput(await transformInput(source, target.path, context, args, limits, session), args.encoding, limits);
  let crossLineMatches: Match[] | undefined;
  if (matcher.crossLine) {
    const rawBytes = source instanceof Uint8Array
      ? source
      : await collectBytes(source, { maxBytes: limits.maxFileBytes, signal: context.signal });
    source = rawBytes;
    crossLineMatches = matcher.matchBuffer(rawBytes, true);
    // Binary input must use the record path so skipping and match notices stay consistent.
    const textInput = args.nullData || binary === "text" || rawBytes.indexOf(0) === -1;
    if (textInput && args.onlyMatching && args.replacement === undefined && !args.invert && args.mode === "lines") {
      state.bytesRead = rawBytes.length;
      state.bytesSearched = rawBytes.length;
      const selectedOutput = !args.quiet;
      const fileOutputStart = limits.outputBytes;
      let lastMatchedLine = 0;
      let lineNum = 1;
      let lineStart = 0;
      let byteIndex = 0;
      for (const m of crossLineMatches) {
        const tickPending = limits.tick();
        if (tickPending) await tickPending;
        // Match starts are ordered. Never rescan the prefix of the file.
        for (; byteIndex < m.start; byteIndex++) {
          const tickPending = limits.tick();
          if (tickPending) await tickPending;
          if (rawBytes[byteIndex] === 10) { lineNum++; lineStart = byteIndex + 1; }
        }
        if (totals.matched_lines >= args.maxCount && lineNum > lastMatchedLine) break;
        let endLine = lineNum;
        for (let i = m.start; i < m.end - 1; i++) {
          const tickPending = limits.tick();
          if (tickPending) await tickPending;
          if (rawBytes[i] === 10) endLine++;
        }
        totals.matched_lines += Math.max(0, endLine - Math.max(lastMatchedLine + 1, lineNum) + 1);
        lastMatchedLine = endLine;
        totals.matches++;
        if (args.quiet && !args.stats) break;
        if (selectedOutput) {
          const syntheticLine: Line = {
            number: lineNum,
            offset: lineStart,
            rawBytes: rawBytes.subarray(m.start, m.end),
            rawLength: m.end - m.start,
            content: rawBytes.subarray(lineStart),
            bytes: rawBytes.subarray(lineStart),
            all: true,
            terminated: true,
          };
          await printer.record(target.label, syntheticLine, [relativeMatch(m, lineStart)], true, filename, true, endLine - lineNum + 1);
        }
      }
      if (limits.outPos > 0) await limits.flush();
      const matched = totals.matched_lines > 0;
      totals.searches_with_match = matched ? 1 : 0;
      totals.bytes_searched = state.bytesSearched;
      totals.bytes_printed = limits.outputBytes - fileOutputStart;
      if (started !== undefined) totals.elapsed = elapsed(performance.now() - started);
      return { found: matched, stats: totals };
    }
  }
  let before: { line: Line; matches: Match[] }[] | undefined;
  let beforeBytes = 0;
  let lastPrinted = 0;
  let after = 0;
  let begun = false;
  let binaryPrinted = false;
  let lastSelectedEnd = 0;
  let selectedCount = 0;
  let fileOutputStart = limits.outputBytes;
  const begin = async () => {
    if (begun) return;
    begun = true; fileOutputStart = limits.outputBytes;
    if (args.mode === "json") await printer.event("begin", { path: data(pathBytes(target.label)) });
  };
  const selectedOutput = !args.quiet && (args.mode === "lines" || args.mode === "json");
  const binaryOutput = selectedOutput && args.mode === "lines" && binary === "binary";
  const needAll = args.color === "always" || args.color === "ansi" || args.vimgrep || args.replacement !== undefined || args.onlyMatching || args.mode === "json" || args.mode === "matches" || args.stats === true;
  const batchSize = () => Number.isFinite(args.maxCount) || args.quiet && args.mode !== "json" || args.mode === "with" || args.mode === "without" || binaryOutput && state.binaryOffset !== null ? 1 : 128;
  // Large multiline subjects are already buffered; retain only the current batch
  // of records unless finite line limits need a full scan.
  let syncBatches = source instanceof Uint8Array && !(source.length > 64 * 1024
    && crossLineMatches !== undefined && limits.maxLineBytes === Infinity)
    ? trySyncLineBatches(source, limits, state, binary, args.nullData, batchSize, needAll, args.crlf) : undefined;
  let matchGroups: WeakMap<Line, { matches: Match[]; lines: number; blocks: number }> | undefined;
  let groupedIterator: AsyncIterator<Line[]> | undefined;
  if (crossLineMatches?.length && (args.mode === "json" || args.replacement !== undefined && args.mode === "lines") && !args.invert && source instanceof Uint8Array) {
    matchGroups = new WeakMap();
    const groups = matchGroups;
    const input = syncBatches ? syncBatches[Symbol.iterator]()
      : lineBatches(source, limits, state, binary, args.nullData, batchSize, needAll, args.crlf)[Symbol.asyncIterator]();
    groupedIterator = (async function* () {
      let grouped: Line[] = [];
      let records: Line[] = [];
      let index = 0, matchIndex = 0, blocks = 0;
      try {
        while (true) {
          if (index === records.length) {
            const next = await input.next();
            if (next.done) break;
            records = next.value;
            index = 0;
          }
          if (grouped.length >= 128) {
            // Keep the adjacent match group available for merging.
            const tail = grouped.at(-1)!;
            if (groups.has(tail)) {
              grouped.pop();
              yield grouped;
              grouped = [tail];
            } else {
              yield grouped;
              grouped = [];
            }
          }
          const tickPending = limits.tick();
          if (tickPending) await tickPending;
          const first = records[index++]!;
          let last = first;
          let end = last.offset + last.rawLength;
          const matches: Match[] = [];
          while (matchIndex < crossLineMatches.length) {
            const tickPending = limits.tick();
            if (tickPending) await tickPending;
            const match = crossLineMatches[matchIndex]!;
            if (match.start >= end && !(match.start === end && !last.terminated)) break;
            while (match.end > end) {
              if (index === records.length) {
                const next = await input.next();
                if (next.done) break;
                records = next.value;
                index = 0;
              }
              const tickPending = limits.tick();
              if (tickPending) await tickPending;
              last = records[index++]!;
              end = last.offset + last.rawLength;
            }
            matches.push(relativeMatch(match, first.offset));
            matchIndex++;
          }
          if (matches.length === 0) { grouped.push(first); continue; }
          const previous = grouped.at(-1);
          const previousGroup = previous && groups.get(previous);
          const mergePrevious = previousGroup && previous!.offset + previous!.rawLength === first.offset && blocks < args.maxCount;
          const start = mergePrevious ? previous! : first;
          const combinedMatches = mergePrevious ? previousGroup.matches : matches;
          if (mergePrevious) for (const match of matches) {
            const tickPending = limits.tick();
            if (tickPending) await tickPending;
            combinedMatches.push(relativeMatch(match, previous!.offset - first.offset));
          }
          const bytes = source.subarray(start.offset, end);
          const line: Line = {
            number: start.number, offset: start.offset, rawBytes: bytes, rawLength: bytes.length,
            content: bytes, bytes, all: true, terminated: last.terminated,
          };
          if (mergePrevious) { grouped.pop(); groups.delete(previous!); }
          groups.set(line, { matches: combinedMatches, lines: last.number - start.number + 1, blocks: (mergePrevious ? previousGroup.blocks : 0) + 1 });
          grouped.push(line);
          blocks++;
        }
        if (grouped.length) yield grouped;
      } finally {
        await input.return?.(undefined);
      }
    })();
    syncBatches = undefined;
  }
  let syncIdx = 0;
  let matchIndex = 0;
  const activeMatches = new Set<Match>();
  let asyncIter = groupedIterator;
  let failure: { reason: unknown } | undefined;
  try {
  records: while (true) {
    let batch: Line[];
    if (syncBatches !== undefined) {
      if (syncIdx >= syncBatches.length) break;
      batch = syncBatches[syncIdx++]!;
    } else {
      asyncIter ??= lineBatches(source, limits, state, binary, args.nullData, batchSize, needAll, args.crlf, (crossLineMatches !== undefined || matcher.literalAsciiBytes !== undefined) && args.before === 0)[Symbol.asyncIterator]();
      const next = await asyncIter.next();
      if (next.done) { asyncIter = undefined; break; }
      batch = next.value;
    }
    const batchRes = crossLineMatches === undefined ? matcher.batchSync(batch) : undefined;
    const results = batchRes instanceof Promise ? await batchRes : batchRes;
    for (let index = 0; index < batch.length; index++) {
      const line = batch[index]!;
      state.bytesSearched = line.offset + line.rawLength;
      const tickPending = limits.tick();
      if (tickPending) await tickPending;
      if (binaryOutput && state.binaryOffset !== null && totals.matched_lines > 0) {
        await printer.binary(target.label, state.binaryOffset, filename); binaryPrinted = true; break records;
      }
      const matchGroup = matchGroups?.get(line);
      const matches = matchGroup?.matches ?? results?.[index] ?? [];
      const lineCount = matchGroup?.lines ?? 1;
      let matchCount = matches.length;
      if (crossLineMatches && !matchGroup) {
        const lineStart = line.offset;
        const lineEnd = lineStart + line.content.length;
        // Admit each match once and count it only on its starting record.
        while (matchIndex < crossLineMatches.length && crossLineMatches[matchIndex]!.start <= lineEnd) {
          const tickPending = limits.tick();
          if (tickPending) await tickPending;
          const match = crossLineMatches[matchIndex++]!;
          activeMatches.add(match);
          if (match.start >= lineStart) matchCount++;
        }
        // Retain only spans that can overlap this or a later record. A set
        // also handles overlapping spans whose end offsets are not ordered.
        for (const match of activeMatches) {
          const tickPending = limits.tick();
          if (tickPending) await tickPending;
          if (match.end > match.start ? match.end <= lineStart : match.start < lineStart) {
            activeMatches.delete(match);
          } else {
            matches.push({
              start: Math.max(0, match.start - lineStart),
              end: Math.min(line.content.length, match.end - lineStart),
            });
          }
        }
      }
      const limitedInvertedTail = args.invert && selectedCount >= args.maxCount && after > 0 && line.rawLength === line.content.length;
      const selected = (matches.length > 0) !== args.invert || limitedInvertedTail;
      if (selected) lastSelectedEnd = line.offset + line.rawLength;
      if (selected && selectedCount < args.maxCount) {
        selectedCount += matchGroup?.blocks ?? 1; totals.matched_lines += lineCount; totals.matches += args.invert ? 0 : matchCount;
        if (!args.stats && (args.quiet && args.mode !== "json" || args.mode === "with" || args.mode === "without")) break records;
        if (selectedOutput) {
          await begin();
          if (state.binaryOffset !== null && args.mode !== "json") {
            if (!binaryPrinted) { await printer.binary(target.label, state.binaryOffset, filename); binaryPrinted = true; }
            break records;
          }
          if (before) for (const previous of before) if (previous.line.number > lastPrinted) {
            await printer.record(target.label, previous.line, previous.matches, false, filename); lastPrinted = previous.line.number;
          }
          await printer.record(target.label, line, args.invert ? [] : matches, true, filename, matchGroup !== undefined, lineCount); lastPrinted = line.number + lineCount - 1;
          after = args.after;
        }
      } else if ((after || args.passthru) && selectedOutput) {
        await begin();
        if (selected) { selectedCount += matchGroup?.blocks ?? 1; totals.matched_lines += lineCount; totals.matches += args.invert && !limitedInvertedTail ? 0 : matchCount; }
        await printer.record(target.label, line, matches, selected, filename, matchGroup !== undefined, lineCount); lastPrinted = line.number + lineCount - 1; if (after) after--;
      }
      if (binaryOutput && args.before > 0 && state.binaryOffset !== null) break records;
      if (!args.passthru && selectedCount >= args.maxCount && (!selectedOutput || after === 0)) {
        state.bytesSearched = Math.max(lastSelectedEnd, args.invert || line.rawLength === line.content.length ? line.offset : 0);
        break records;
      }
      if (args.before > 0) {
        before ??= [];
        before.push({ line, matches }); beforeBytes += line.rawLength;
        while (before.length > args.before) beforeBytes -= before.shift()!.line.rawLength;
        if (beforeBytes > limits.maxFileBytes) throw new SearchError("context buffer byte limit exceeded");
      }
    }
    if (!groupedIterator && syncBatches === undefined && limits.outPos > 0) await limits.flush();
  }
  } catch (error) {
    failure = { reason: error };
  }
  try { await asyncIter?.return?.(); }
  catch (error) { if (!failure) throw error; }
  if (failure) throw failure.reason;
  if (binaryOutput && state.binaryOffset !== null && totals.matched_lines > 0 && !binaryPrinted) {
    await printer.binary(target.label, state.binaryOffset, filename);
  }
  const matched = totals.matched_lines > 0;
  const found = args.mode === "without" ? !matched && !state.skipped : matched;
  totals.searches_with_match = matched ? 1 : 0;
  totals.bytes_searched = state.bytesSearched;
  if (selectedOutput) totals.bytes_printed = limits.outputBytes - fileOutputStart;
  if (started !== undefined) totals.elapsed = elapsed(performance.now() - started);
  if (!args.quiet) {
    if ((args.mode === "with" || args.mode === "without") && found) await printer.filename(target.label);
    if ((args.mode === "count" || args.mode === "matches") && (matched || args.includeZero) && !state.skipped) {
      // Cross-line searches count occurrences, not the records they span.
      const amount = !args.invert && (crossLineMatches !== undefined || args.mode === "matches" || args.onlyMatching) ? totals.matches : totals.matched_lines;
      await printer.count(target.label, amount, filename);
    }
    if (begun && args.mode === "json") {
      await printer.event("end", { path: data(pathBytes(target.label)), binary_offset: state.binaryOffset, stats: totals });
    }
  }
  // JSON summaries aggregate only searches that emitted begin/end events.
  return { found, stats: args.mode === "json" && !begun ? stats() : totals };
}


function executeRgSlow(
  context: Parameters<CommandDefinition["execute"]>[0],
  executor: RegexExecutor,
  options: SearchOptions,
): ReturnType<CommandDefinition["execute"]> {
  return withRegexSession(context, executor, session => {
        const started = performance.now();
        let args: Arguments | undefined;
        let limits: Limits | undefined;
        let failed = false;
        let found = false;
        return (async () => {
        try {
          limits = new Limits(context, options);
          args = parse(getCommandArguments(context));
          if (args.help) {
            await limits.output(bytesFrom(`Usage: rg [OPTIONS] PATTERN [PATH ...]
Search files for PATTERN. PATH - reads standard input.
Default input depends on shell configuration.

  -e, --regexp=PATTERN     Add a pattern (repeatable)
  -f, --file=FILE          Read patterns from FILE
  -E, --encoding=ENCODING  Decode input (default: auto BOM detection)
      --no-encoding       Restore automatic BOM detection
  -z, --search-zip         Search compressed files using virtual decoders
      --pre=COMMAND       Search output of a registered virtual command
      --pre-glob=GLOB     Select files to preprocess
  -r, --replace=TEXT       Replace matches with text and capture references
      --trim              Trim leading ASCII whitespace
  -F, --fixed-strings      Use fixed strings
      --indexed           Query up to 100 provider candidates in one directory
                          Requires --no-ignore and one literal; no traversal fallback
                          Incomplete index results print a warning and exit 2
      --max-filesize=SIZE  Filter discovered files (bytes or K/M/G)
      --ignore-file=FILE   Read an explicit virtual ignore file
      --no-ignore-files   Disable explicit ignore files
      --ignore-files      Enable explicit ignore files
      --maxdepth=NUM      Alias for --max-depth
  -j, --threads=NUM        Accept a count (virtual execution stays serial)
  -U, --multiline          Admit line-compatible searches only
  -i, --ignore-case        Ignore case distinctions
  -s, --case-sensitive     Match case sensitively
  -S, --smart-case         Infer case sensitivity from the pattern
  -v, --invert-match       Select nonmatching lines
  -w, --word-regexp        Match whole words
  -x, --line-regexp        Match whole lines
  -n, --line-number        Print line numbers
  -N, --no-line-number     Suppress line numbers
  -H, --with-filename      Print filenames
  -I, --no-filename        Suppress filenames
  -o, --only-matching      Print matching parts
  -l, --files-with-matches Print filenames with matches
      --files-without-match Print filenames without matches
      --files             List files without searching
      --type-add=TYPE:GLOB Add a glob or TYPE:include:OTHER types
      --type-clear=TYPE    Remove a file type definition
      --type-list          List file types and their globs
  -c, --count              Print matching line counts
      --count-matches     Print match counts
      --json              Emit JSON events
      --stats             Report aggregate search statistics
  -q, --quiet              Suppress normal output
  -g, --glob=GLOB          Include or exclude paths (repeatable)
      --iglob=GLOB        Case-insensitive glob
  -t, --type=TYPE          Include a file type
  -T, --type-not=TYPE      Exclude a file type
  -., --hidden             Search hidden files
  -L, --follow             Follow symbolic links
      --no-ignore         Disable ignore-file filtering
  -u, --unrestricted       Relax ignore, hidden and binary filtering (repeatable)
  -a, --text               Search binary files as text
  -A, --after-context=NUM  Print NUM lines after matches
  -B, --before-context=NUM Print NUM lines before matches
  -C, --context=NUM        Print NUM lines before and after matches
  -M, --max-columns=NUM   Omit output lines longer than NUM bytes (0 disables)
      --max-columns-preview  Show the start of omitted long lines
  -m, --max-count=NUM      Limit matching lines per file
  -d, --max-depth=NUM     Limit directory traversal depth
      --column            Print columns
  -b, --byte-offset        Print byte offsets
  -0, --null               NUL-terminate filenames
      --null-data         Use NUL-delimited records
      --crlf              Handle CRLF line endings
      --heading           Group output by filename
      --sort=SORT         Sort by none, path, modified, accessed or created
      --sortr=SORT        Reverse the selected sort order
  -p, --pretty            Print headings, line numbers and ANSI colors
      --color=WHEN        never, auto (plain byte stream), always or ansi
      --colors=SPEC       Set path, line, column or match colors and styles
      --vimgrep           Print each match with path, line and column
      --passthru          Print nonmatching lines too
      --field-match-separator=TEXT    Separate matching fields (default :)
      --field-context-separator=TEXT  Separate context fields (default -)
      --path-separator=BYTE           Set the displayed path separator
  -h, --help              Display this help and exit
  -V, --version           Display implementation information and exit
      --                  End options

Exit status: 0 when a match is found, 1 when none is found, 2 on error.
Regular expression support depends on the configured regex executor.
The default supports UTF-8 literals and bounded ASCII regular expressions.
Regex operators: . ^ $ [...] (...) | * + ? {n,m}; -F treats patterns literally.
Word selection (-w, \\w, \\b) supports Unicode letters, marks and numbers.
Unicode case selection and extended regex syntax require a configured executor.
`));
            await limits.flush();
            return { exitCode: 0 };
          }
          if (args.version) {
            await limits.output(bytesFrom(`rg (safe-bash bounded implementation)\n${args.version === "long" ? `Regex engine: ${options.regexExecutor === undefined ? "bounded ASCII regular expressions and UTF-8 literals" : "configured bounded regex executor (capabilities depend on provider)"}\nNative ripgrep revision, PCRE2 and SIMD capabilities are not reported by this implementation.\n` : ""}`));
            await limits.flush();
            return { exitCode: 0 };
          }
          if (args.typeList) {
            for (const [name, globs] of Object.entries(args.fileTypes ?? defaultFileTypes).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) {
              await limits.output(`${name}: ${[...new Set(globs)].sort().join(", ")}\n`);
            }
            await limits.flush();
            return { exitCode: 0 };
          }
          if (args.mode !== "files" && args.patternFiles.includes("-") && args.paths.includes("-")) {
            throw new SearchError("cannot search stdin while also reading patterns from stdin");
          }
          const selection = selectInput(context, args, options);
          if (args.indexed) context = Object.create(context, { fs: { value: Object.create(context.fs, {
            // Candidate validation must remain true when normal input opens later.
            readlink: { value() { throw new FsError("ELOOP", { message: "indexed search does not follow symlinks" }); } },
          }) } });
          const report = async (error: unknown) => {
            context.signal.throwIfAborted(); failed = true;
            await limits!.flush();
            if (args!.indexed || args!.messages) await diagnostic(context, error);
          };
          let drainReads: (() => Promise<void>) | undefined;
          let readFailure: { reason: unknown } | undefined;
          const walker = new Walker(context, args, limits, async error => {
            if (readFailure) throw readFailure.reason;
            await drainReads?.();
            await report(error);
          }, session);
          const indexed = args.indexed ? await walker.indexedTargets() : undefined;
          if (indexed && !indexed.complete) await diagnostic(context, new SearchError("indexed search is incomplete; missing matches do not prove absence"));
          if (!indexed && walker.needsValidation()) await walker.validate();
          let activePatterns: readonly string[];
          if (args.mode === "files") {
            activePatterns = [];
          } else if (args.patternFiles.length === 0) {
            let bytes = 0;
            for (let i = 0; i < args.patterns.length; i++) {
              bytes += utf8ByteLength(args.patterns[i]!);
              if (bytes > limits.maxPatternBytes) throw new SearchError("pattern byte limit exceeded");
            }
            activePatterns = args.patterns;
          } else {
            activePatterns = await patterns(context, args, limits);
          }
          if (args.mode !== "files" && args.maxCount === 0) return { exitCode: indexed && !indexed.complete ? 2 : 1 };
          const matcher = new Matcher(activePatterns, args, session, options.regexExecutor === undefined && inProcessRegexProviders.has(executor.provider));
          if (args.mode !== "files" && matcher.literalAsciiBytes === undefined) {
            const initBatch = matcher.batchSync(EMPTY_RG_LINES);
            if (initBatch instanceof Promise) await initBatch;
          }
          const printer = new Printer(args, limits);
          const totals = stats();
          if (args.mode === "files") {
            await walker.walkTargets(selection.paths, selection.implicit, target => {
              found = true;
              if (args!.quiet) return false;
              const pending = printer.filenameSyncOrAsync(target.label);
              return pending ? pending.then(() => true) : true;
            });
          } else {
            const multiPaths = selection.paths.length > 1;
            const sequential = args.quiet || args.pre.length > 0 || selection.paths.includes("-");
            let runTargetSlow: ((target: FileTarget, showFilename: boolean, input?: ByteSource) => Promise<boolean>) | undefined;
            const getRunTargetSlow = () => (runTargetSlow ??= async (target: FileTarget, showFilename: boolean, input?: ByteSource): Promise<boolean> => {
              try {
                const result = await searchFile(context, args!, limits!, matcher, printer, target, context.stdin, showFilename, session, input);
                found ||= result.found;
                totals.searches += result.stats.searches;
                totals.searches_with_match += result.stats.searches_with_match;
                totals.bytes_searched += result.stats.bytes_searched;
                totals.bytes_printed += result.stats.bytes_printed;
                totals.matched_lines += result.stats.matched_lines;
                totals.matches += result.stats.matches;
                const nanos = totals.elapsed.nanos + result.stats.elapsed.nanos;
                totals.elapsed = { secs: totals.elapsed.secs + result.stats.elapsed.secs + Math.floor(nanos / 1_000_000_000), nanos: nanos % 1_000_000_000, human: "" };
                totals.elapsed.human = `${(totals.elapsed.secs + totals.elapsed.nanos / 1_000_000_000).toFixed(6)}s`;
                if (!args!.stats && args!.quiet && found && args!.mode !== "json") return false;
              } catch (error) { if (error instanceof SearchError || error instanceof RegexExecutionError) throw error; await report(error); }
              return true;
            });
            const prefetchAbort = new AbortController();
            const readContext = Object.create(context, {
              signal: { value: AbortSignal.any([context.signal, prefetchAbort.signal]) },
            }) as CommandContext;
            const pendingReads: { target: FileTarget; showFilename: boolean; input: AsyncGenerator<Uint8Array>; first: Promise<IteratorResult<Uint8Array>> }[] = [];
            const runFirstRead = async () => {
              const pending = pendingReads[0]!;
              const source = (async function* () {
                const first = await pending.first;
                if (!first.done) yield first.value;
                yield* pending.input;
              })();
              try { await getRunTargetSlow()(pending.target, pending.showFilename, source); }
              catch (reason) { readFailure = { reason }; prefetchAbort.abort(); }
              try {
                await pending.first.catch(() => {});
                await pending.input.return(undefined);
              } catch (reason) { readFailure ??= { reason }; }
              pendingReads.shift();
              if (readFailure) { prefetchAbort.abort(); throw readFailure.reason; }
            };
            drainReads = async () => { while (pendingReads.length) await runFirstRead(); };
            try {
              const onTarget = async (target: FileTarget) => {
                const showFilename = args!.filename ?? (target.recursive || multiPaths);
                if (sequential || target.explicit) {
                  await drainReads!();
                  return getRunTargetSlow()(target, showFilename);
                }
                const snapshot = { path: target.path, label: target.label, explicit: target.explicit, recursive: target.recursive };
                const input = fileInput(readContext, target.path, limits!);
                const first = input.next();
                // A later file may fail before its ordered turn reaches the matcher.
                void first.catch(() => {});
                pendingReads.push({ target: snapshot, showFilename, input, first });
                if (pendingReads.length >= READ_WINDOW) await runFirstRead();
                return true;
              };
              if (indexed) {
                for (const target of indexed.targets) if (!await onTarget(target)) break;
              } else await walker.walkTargets(selection.paths, selection.implicit, onTarget);
              await drainReads();
            } finally {
              prefetchAbort.abort();
              await Promise.allSettled(pendingReads.map(async pending => {
                await pending.first.catch(() => {});
                await pending.input.return(undefined);
              }));
              pendingReads.length = 0;
              drainReads = undefined;
            }
          }
          const totalElapsed = elapsed(performance.now() - started);
          if (args.mode === "json") await printer.event("summary", { elapsed_total: totalElapsed, stats: totals });
          else if (args.stats) await limits.output(`\n${totals.matches} matches\n${totals.matched_lines} matched lines\n${totals.searches_with_match} files contained matches\n${totals.searches} files searched\n${totals.bytes_printed} bytes printed\n${totals.bytes_searched} bytes searched\n${totals.elapsed.human.slice(0, -1)} seconds spent searching\n${totalElapsed.human.slice(0, -1)} seconds total\n`);
          await limits.flush();
          return { exitCode: indexed && (!indexed.complete || failed) ? 2 : args.quiet && found ? 0 : failed ? 2 : found ? 0 : 1 };
        } catch (error) {
          context.signal.throwIfAborted();
          if (error instanceof OutputClosed) return { exitCode: 0 };
          try { await limits?.flush(); } catch (flushErr) { if (flushErr instanceof OutputClosed) return { exitCode: 0 }; }
          if (args?.indexed || args?.messages !== false) await diagnostic(context, error);
          return { exitCode: 2 };
        }
        })();
  });
}

async function executeRgWithConfig(context: CommandContext, executor: RegexExecutor, options: SearchOptions, path: string): Promise<import("safe-bash-contracts").CommandResult> {
  try {
    if (parse(context.args, undefined, true).noConfig) return await executeRgSlow(context, executor, options);
    const maximum = options.maxFileBytes ?? Infinity;
    const bytes = await collectBytes(requiredFileInput(context, searchRequirements, "file", pathFor(context, path), maximum), { maxBytes: maximum, signal: context.signal });
    const configArgs = new TextDecoder("utf-8", { fatal: true }).decode(bytes).split("\n").map(line => line.trim()).filter(line => line.length > 0 && !line.startsWith("#"));
    const original = getCommandArguments(context);
    const argumentsWithConfig = original.slice(0, 0).concat(createCommandArguments(configArgs), original);
    const configured = Object.create(context, {
      args: { value: argumentsWithConfig.args },
      argumentValues: { value: argumentsWithConfig },
    }) as CommandContext;
    return await executeRgSlow(configured, executor, options);
  } catch (error) {
    context.signal.throwIfAborted();
    await diagnostic(context, error);
    return { exitCode: 2 };
  }
}

export function createRgCommand(executor: RegexExecutor, options: SearchOptions = {}): CommandDefinition {
  const def: CommandDefinition = {
    name: "rg",
    filesystemRequirements: searchRequirements,
    description: "Search virtual files or stdin with recursive filtering and structured results",
    async execute(context) {
      context.signal.throwIfAborted();
      const fs = scopeFuseFileSystem(context.fs, () => {}, context.signal);
      context.registerCleanup?.(() => fs.destroy());
      const work = Object.create(context, { fs: { value: fs } }) as CommandContext;
      try {
        const config = context.env.RIPGREP_CONFIG_PATH;
        return config ? await executeRgWithConfig(work, executor, options, config) : await executeRgSlow(work, executor, options);
      } finally { await fs.destroy(); }
    },
  };
  if (isDefaultCommandOptions(options)) builtInDirectContextExecutors.add(def.execute);
  return def;
}
