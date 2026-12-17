import type { CommandDefinition } from "safe-bash-contracts";
import { createOutputOperation } from "safe-bash-contracts/output";
import { Budget, TsortError, quote, settings, type TsortCommandsOptions } from "./internal.js";
import { Lifecycle, Reader } from "./io.js";
import { sort } from "./graph.js";

export function createTsortCommand(options: TsortCommandsOptions = {}): CommandDefinition {
  const limits = settings(options);
  return { name: "tsort", description: "Topologically sort pairs of byte-valued node names", async execute(context) {
    const output = createOutputOperation(context, context.stdout);
    const budget = new Budget(context, limits, output.signal);
    let lifecycle: Lifecycle | undefined;
    let failure: { reason: unknown } | undefined;
    let primary: { reason: unknown } | undefined;
    let exitCode = 0;
    try {
      lifecycle = new Lifecycle(budget, output);
      const args = budget.arguments();
      let optionsEnded = false;
      let information: string | undefined;
      const files: string[] = [];
      for (const argument of args) {
        if (!optionsEnded && argument === "--") { optionsEnded = true; continue; }
        if (!optionsEnded && argument.startsWith("--")) {
          const equals = argument.indexOf("=");
          const name = equals < 0 ? argument : argument.slice(0, equals);
          const option = name.length > 2 ? ["--help", "--version"].find(value => value.startsWith(name)) : undefined;
          if (option === undefined) throw new TsortError(`unrecognized option '${argument}'`, true);
          if (equals >= 0) throw new TsortError(`option '${option}' doesn't allow an argument`, true);
          information = option;
          break;
        }
        if (!optionsEnded && argument.length > 1 && argument.startsWith("-")) {
          for (let index = 1; index < argument.length; index++) {
            if (argument[index] !== "w") throw new TsortError(`invalid option -- '${argument[index]}'`, true);
          }
          continue;
        }
        files.push(argument);
        if (context.env.POSIXLY_CORRECT !== undefined) optionsEnded = true;
      }
      if (information !== undefined) {
        await lifecycle.write(information === "--help" ? `Usage: tsort [OPTION] [FILE]
Write totally ordered list consistent with the partial ordering in FILE.

With no FILE, or when FILE is -, read standard input.

      --help
         display this help and exit
      --version
         output version information and exit

GNU coreutils online help: <https://www.gnu.org/software/coreutils/>
Report any translation bugs to <https://translationproject.org/team/>
Full documentation <https://www.gnu.org/software/coreutils/tsort>
or available locally via: info '(coreutils) tsort invocation'
` : `tsort (GNU coreutils) 9.10
Copyright (C) 2026 Free Software Foundation, Inc.
License GPLv3+: GNU GPL version 3 or later <https://gnu.org/licenses/gpl.html>.
This is free software: you are free to change and redistribute it.
There is NO WARRANTY, to the extent permitted by law.

Written by Mark Kettenis.
`);
      } else {
        if (files.length > 1) throw new TsortError(`extra operand ${quote(files[1]!, context.env)}`, true);
        const reader = new Reader(files[0] ?? "-", lifecycle);
        await reader.open();
        exitCode = await sort(reader, lifecycle);
      }
      await lifecycle.flush();
    } catch (error) {
      primary = { reason: error };
      if (error instanceof TsortError && !output.signal.aborted && lifecycle) {
        exitCode = 1;
        try { await lifecycle.write(`tsort: ${error.message}\n${error.usage ? "Try 'tsort --help' for more information.\n" : ""}`, true); }
        catch (reporting) { failure = { reason: new AggregateError([error, reporting], "tsort failure reporting failed") }; }
      } else failure = { reason: error };
    }
    try { await output.close(); }
    catch (cleanup) {
      const previous = failure ?? primary;
      failure = { reason: previous ? new AggregateError([previous.reason, cleanup], "tsort execution and cleanup failed") : cleanup };
    }
    context.signal.throwIfAborted();
    output.signal.throwIfAborted();
    if (failure) throw failure.reason;
    return { exitCode };
  } };
}
