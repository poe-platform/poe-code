import type { CommandDefinition } from "safe-bash-contracts";
import { createOutputOperation } from "safe-bash-contracts/output";
import { Budget, FactorError, bytes, quote, settings, type FactorCommandsOptions } from "./internal.js";
import { Lifecycle, RecordWriter, TokenReader } from "./io.js";
import { factorRecord, parseNumber } from "./factor.js";

export function createFactorCommand(options: FactorCommandsOptions = {}): CommandDefinition {
  const limits = settings(options);
  return { name: "factor", description: "Print prime factors of nonnegative integers", async execute(context) {
    context.signal.throwIfAborted();
    context.checkBudget?.();
    const output = createOutputOperation(context, context.stdout);
    const budget = new Budget(context, limits, output.signal);
    let lifecycle: Lifecycle | undefined;
    let failure: { reason: unknown } | undefined;
    let primary: { reason: unknown } | undefined;
    let exitCode = 0;
    try {
      lifecycle = new Lifecycle(budget, output);
      const operands: string[] = [];
      let optionsEnded = false, debug = false, exponents = false;
      let information: "help" | "version" | undefined;
      for (const argument of budget.arguments()) {
        if (!optionsEnded && argument === "--") { optionsEnded = true; continue; }
        if (!optionsEnded && argument.startsWith("--")) {
          const equals = argument.indexOf("=");
          const option = equals < 0 ? argument.slice(2) : argument.slice(2, equals);
          const matches = ["-debug", "exponents", "help", "version"].filter(name => name.startsWith(option));
          if (matches.length > 1) throw new FactorError(`option '${argument}' is ambiguous; possibilities: ${matches.map(name => `'--${name}'`).join(" ")}`, true);
          const matched = matches[0];
          if (!matched) throw new FactorError(`unrecognized option '${argument}'`, true);
          if (equals >= 0) throw new FactorError(`option '--${matched}' doesn't allow an argument`, true);
          if (matched === "-debug") debug = true;
          else if (matched === "exponents") exponents = true;
          else { information = matched as "help" | "version"; break; }
        } else {
          if (!optionsEnded && argument.length > 1 && argument.startsWith("-")) {
            for (let index = 1; index < argument.length; index++) {
              if (argument[index] !== "h") throw new FactorError(`invalid option -- '${argument[index]}'`, true);
              exponents = true;
            }
            continue;
          }
          operands.push(argument);
          if (context.env.POSIXLY_CORRECT !== undefined) optionsEnded = true;
        }
      }
      if (information) {
        const message = information === "version" ? `factor (safe-bash virtual implementation)
GNU coreutils 9.7 command-line reference.
Copyright (c) 2026 Poe Platform
License MIT. This software is provided without warranty.
` : `Usage: factor [OPTION] [NUMBER]...
Print the prime factors of each specified integer NUMBER.  If none
are specified on the command line, read them from standard input.

  -h, --exponents   print repeated factors in form p^e unless e is 1
      --help        display this help and exit
      --version     output version information and exit

GNU coreutils online help: <https://www.gnu.org/software/coreutils/>
Full documentation <https://www.gnu.org/software/coreutils/factor>
or available locally via: info '(coreutils) factor invocation'

Safe Bash implementation: English messages; C/POSIX and UTF-8 quoting.
${limits.maxValue === Infinity ? "" : `Maximum supported value: ${limits.maxValue}\n`}`;
        budget.outputRoom(message.length);
        const release = budget.retain(message.length);
        try { await lifecycle.write(bytes(message)); }
        finally { release(); }
      } else {
        const terminal = context.shellPredicates?.terminal(1) ?? false;
        const writer = new RecordWriter(lifecycle);
        const process = async (input: string): Promise<void> => {
          budget.number();
          budget.check(input.length, limits.maxTokenBytes, "token bytes");
          const value = await parseNumber(input, budget);
          if (typeof value === "string") {
            exitCode = 1;
            const suffix = value === "invalid" ? " is not a valid positive integer\n" : ` exceeds supported maximum ${limits.maxValue}\n`;
            await lifecycle!.diagnostic(`factor: ${quote(input, budget, 8 + suffix.length)}${suffix}`);
          } else {
            // Match GNU's 64-bit, two-word input classification (top bit clear).
            if (debug) await lifecycle!.diagnostic(value < 1n << 127n
              ? "[using single-precision arithmetic] " : "[using arbitrary-precision arithmetic] ");
            const { record, release } = await factorRecord(value, budget, exponents);
            try { await writer.append(record); }
            finally { release(); }
            if (terminal) await writer.finish();
          }
        };
        if (operands.length) { for (const operand of operands) await process(operand); }
        else {
          const reader = new TokenReader(lifecycle);
          for (;;) {
            let token: string | undefined;
            try { token = await reader.next(); }
            catch (error) {
              if (budget.failure) throw budget.failure.reason;
              try { await writer.finish(); }
              catch (flush) { throw new AggregateError([error, flush], "factor input and output failed"); }
              throw error;
            }
            if (token === undefined) break;
            await process(token);
          }
        }
        await writer.finish();
      }
    } catch (error) {
      primary = { reason: error };
      if (error instanceof FactorError && !budget.failure && !output.signal.aborted && lifecycle) {
        exitCode = 1;
        try { await lifecycle.diagnostic(`factor: ${error.message}\n${error.usage ? "Try 'factor --help' for more information.\n" : ""}`); }
        catch (reporting) { failure = { reason: new AggregateError([error, reporting], "factor failure reporting failed") }; }
      } else failure = { reason: error };
    }
    try { await output.close(); }
    catch (cleanup) {
      const previous = failure ?? primary;
      failure = { reason: previous ? new AggregateError([previous.reason, cleanup], "factor execution and cleanup failed") : cleanup };
    }
    finally { budget.close(); }
    context.signal.throwIfAborted();
    output.signal.throwIfAborted();
    if (budget.failure) throw budget.failure.reason;
    if (failure) throw failure.reason;
    return { exitCode };
  } };
}
