import { builtInDirectContextExecutors } from "safe-bash-contracts/runtime-control";
import { FsError, subscribeAbort, type CommandDefinition, type CommandResult } from "safe-bash-contracts";
import { createOutputOperation } from "safe-bash-contracts/output";
import { publicDiagnosticMessage } from "safe-bash-contracts/diagnostics";
import { Budget, PrError, fileQuote, settings, type PrCommandsOptions } from "./internal.js";
import { Lifecycle, Reader, fsDetail } from "./io.js";
import { parseOptions } from "./options.js";
import { Formatter } from "./format.js";
import { formatDate } from "safe-bash-calendar-engine/time-env/format";
import { TimeZone } from "safe-bash-calendar-engine/time-env/calendar";
import { CommandFailure } from "safe-bash-calendar-engine/time-env/shared";

export function createPrCommand(options: PrCommandsOptions = {}): CommandDefinition {
  const limits = settings(options);
  const def: CommandDefinition = { name: "pr", description: "Paginate files and print balanced or merged columns", async execute(context) {
    const output = createOutputOperation(context, context.stdout);
    return new Promise<CommandResult>((resolve, reject) => {
      const unsubscribe = subscribeAbort(output.signal, () => reject(output.signal.reason));
      // Keep admitted operations and their cleanup alive until the host settles them.
      // Cancellation only stops the public caller from waiting for that retirement.
      const pending = (async () => {
        const budget = new Budget(context, limits, output.signal);
        let lifecycle: Lifecycle | undefined;
        let failure: { reason: unknown } | undefined;
        let primary: { reason: unknown } | undefined;
        let exitCode = 0;
        try {
          lifecycle = new Lifecycle(budget, output);
          const parsed = parseOptions(budget.arguments(), budget);
          if (parsed.information) {
            await lifecycle.write(parsed.information === "version" ? "pr (virtual-bash)\n" : `Usage: pr [OPTION]... [FILE]...
Paginate or columnate files for printing.
With no FILE, or when FILE is -, read standard input.
Required arguments also apply to short options; optional arguments attach to
short options or follow '=' on long options.

  +FIRST[:LAST], --pages=FIRST[:LAST]
                    print from FIRST page through LAST (default: last page)
  -COLUMNS, --columns=COLUMNS
                    print in balanced columns, down each column by default
  -a, --across      fill columns across rows instead of down columns
  -b                accepted for compatibility; has no effect
  -c, --show-control-chars
                    show controls as caret notation or octal escapes
  -d, --double-space
                    double-space the output
  -D, --date-format=FORMAT
                    format the header date
  -e[CHAR[WIDTH]], --expand-tabs[=CHAR[WIDTH]]
                    expand input tabs (default: tab character, width 8)
  -f, -F, --form-feed
                    use form feeds between pages instead of newlines
  -h, --header=HEADER
                    use HEADER instead of the file name in page headers
  -i[CHAR[WIDTH]], --output-tabs[=CHAR[WIDTH]]
                    replace spaces with output tabs (default: tab, width 8)
  -J, --join-lines  join full lines without column alignment or truncation
  -l, --length=LINES
                    set page length (default: 66 lines)
  -m, --merge       print files in parallel, one column per file;
                    cannot combine with --across or --columns
  -n[SEP[DIGITS]], --number-lines[=SEP[DIGITS]]
                    number lines (default: tab separator, 5 digits)
  -N, --first-line-number=NUMBER
                    start numbering at NUMBER on the first printed page
  -o, --indent=MARGIN
                    indent each line by MARGIN spaces (default: 0)
  -r, --no-file-warnings
                    suppress file-open diagnostics
  -s[CHAR], --separator[=CHAR]
                    separate columns with CHAR; without -w, disable truncation
  -S[STRING], --sep-string[=STRING]
                    separate columns with STRING (default: empty string)
  -t, --omit-header
                    omit headers and footers, retaining input form feeds
  -T, --omit-pagination
                    omit headers, footers and input form feeds
  -v, --show-nonprinting
                    show nonprinting characters as octal escapes
  -w, --width=WIDTH
                    set width for multiple columns (default: 72 characters)
  -W, --page-width=WIDTH
                    set page width and truncate lines unless -J is used
      --help        display this help and exit
      --version     display version information and exit
`);
            await lifecycle.flush();
          } else {
            const timeLocale = context.env.LC_ALL || context.env.LC_TIME || context.env.LANG || "C";
            let sampled: number | undefined;
            const date = (reader: Reader | undefined): string => {
              if (!parsed.extremities || parsed.length <= 10) return "";
              let milliseconds: number;
              if (reader?.stat) {
                if (reader.stat.mtimeNs === undefined) throw new PrError("invalid header timestamp");
                milliseconds = Number(reader.stat.mtimeNs / 1_000_000n);
              }
              else milliseconds = sampled ??= (options.clock ?? Date.now)();
              const value = new Date(milliseconds);
              if (!Number.isFinite(milliseconds) || Number.isNaN(value.getTime())) throw new PrError("invalid header timestamp");
              const pattern = parsed.dateFormat ?? (context.env.POSIXLY_CORRECT !== undefined && (timeLocale === "C" || timeLocale === "POSIX")
                ? "%b %e %H:%M %Y" : "%Y-%m-%d %H:%M");
              try {
                return formatDate(pattern, BigInt(Math.trunc(milliseconds)) * 1_000_000n, new TimeZone(context.env.TZ ?? "UTC"), {
                  maxArguments: limits.maxArguments, maxArgumentBytes: limits.maxArgumentBytes,
                  maxOutputBytes: Math.min(limits.maxBufferedBytes, limits.maxOutputBytes),
                  maxEnvironmentEntries: 1, maxFormatWidth: limits.maxPageWidth,
                }, timeLocale).slice(0, -1);
              } catch (error) {
                if (error instanceof CommandFailure || error instanceof FsError) throw new PrError(error.message);
                throw error;
              }
            };
            let stdin: Reader | undefined;
            const open = async (name: string): Promise<Reader | undefined> => {
              if (name === "-" && stdin) return stdin;
              const reader = new Reader(name, lifecycle!);
              try { await reader.open(); }
              catch (error) {
                if (!(error instanceof FsError)) throw error;
                exitCode = 1;
                if (!parsed.quiet) {
                  await lifecycle!.write(`pr: ${fileQuote(name)}: ${fsDetail(error)}\n`, true);
                }
                return undefined;
              }
              if (name === "-") stdin = reader;
              return reader;
            };
            const names = parsed.files.length ? parsed.files : ["-"];
            if (!parsed.files.length) parsed.merge = false;
            const groups = parsed.merge ? [names] : names.map(name => [name]);
            for (const group of groups) {
              const formatter = new Formatter({ ...parsed }, lifecycle, group.length);
              const readers: Reader[] = [];
              for (const name of group) { const reader = await open(name); if (reader) readers.push(reader); }
              if (!readers.length) continue;
              const title = parsed.header ?? (parsed.merge || readers[0]!.name === "-" ? "" : readers[0]!.name);
              await formatter.run(readers, date(parsed.merge ? undefined : readers[0]), title);
              await lifecycle.flush();
            }
          }
        } catch (error) {
          primary = { reason: error };
          failure = { reason: error };
          if (!output.signal.aborted && lifecycle && error instanceof PrError) {
            exitCode = 1;
            try {
              await lifecycle.write(`pr: ${publicDiagnosticMessage(error, context.onInternalError)}\n`, true);
              if (error.usage) await lifecycle.write("Try 'pr --help' for more information.\n", true);
              failure = undefined;
            } catch (reporting) { failure = { reason: new AggregateError([error, reporting], "pr failure reporting failed") }; }
          }
        }
        try { await output.close(); }
        catch (cleanup) {
          const previous = failure ?? primary;
          failure = { reason: previous ? new AggregateError([previous.reason, cleanup], "pr execution and cleanup failed") : cleanup };
        }
        context.signal.throwIfAborted();
        output.signal.throwIfAborted();
        if (failure) throw failure.reason;
        return { exitCode };
      })();
      void pending.then(
        result => { unsubscribe(); resolve(result); },
        error => { unsubscribe(); reject(error); },
      );
    });
  } };
  if (options.limits === undefined) builtInDirectContextExecutors.add(def.execute);
  return def;
}
