import { writeFuseFile } from "safe-bash-contracts/filesystem";
import { quoteAwk } from "./awk-quote.js";
import { prettyAwk } from "./awk-pretty.js";
import type { AwkDebugger } from "./awk-debug.js";
import type { AwkProgram, Statement } from "./awk-syntax.js";
import { AwkArray,type Value } from "./awk-values.js";
import { writeBytes,type CommandContext } from "safe-bash-contracts";
import { writeFileOutput } from "safe-bash-contracts/filesystem-output";
import { Budget,ProgramError,bytes,virtualPath } from "safe-bash-io-engine/commands/text-programs/shared";

export interface AwkInspectionOptions {
  dump?: string;
  profile?: string;
  trace?: boolean;
  lint?: string;
}

export class AwkInspection {
  private readonly warnings = new Set<string>();
  private readonly counts = new Map<Statement, number>();
  constructor(private readonly context: CommandContext, private readonly budget: Budget, private readonly options: AwkInspectionOptions, private readonly program?: AwkProgram, private readonly debuggerSession?: AwkDebugger) {}

  uninitialized(name: string): void {
    if (this.options.lint === undefined) return;
    const message = `reference to uninitialized variable '${name}'`;
    if (this.options.lint === "fatal") throw new ProgramError(message);
    this.warnings.add(this.budget.check(message));
  }

  extension(message: string): void {
    if (this.options.lint !== "all" && this.options.lint !== "fatal") return;
    if (this.options.lint === "fatal") throw new ProgramError(message);
    this.warnings.add(this.budget.check(message));
  }

  async observe(statement: Statement, phase: string, variables: ReadonlyMap<string, Value>, locals?: ReadonlyMap<string, Value>, depth = 0): Promise<void> {
    await this.debuggerSession?.observe(statement, variables, locals, depth);
    if (this.options.profile !== undefined) this.counts.set(statement, (this.counts.get(statement) ?? 0) + 1);
    if (this.options.trace) {
      const entry = `+ safe-bash awk ${phase} ${statement.kind}\n`;
      await writeBytes(this.context.stderr, bytes(this.budget.check(entry)), this.context.signal);
    }
  }

  async publish(variables: ReadonlyMap<string, Value>): Promise<void> {
    for (const warning of this.warnings) {
      this.budget.step();
      await writeBytes(this.context.stderr, bytes(this.budget.check(`awk: warning: ${warning}\n`)), this.context.signal);
    }
    await this.debuggerSession?.resume(variables, undefined, 0, true);
    if (this.options.dump !== undefined) {
      let output = "";
      for (const name of [...variables.keys()].sort()) {
        this.budget.step();
        const value = variables.get(name)!;
        const display = value instanceof AwkArray ? `array, ${value.entries.size} elements`
          : value.kind === "number" ? String(value.number) : value.kind === "unset" ? '""' : quoteAwk(value.text, this.budget);
        const entry = `${name}: ${display}\n`;
        if (output.length + entry.length > this.budget.maxBufferBytes) throw new ProgramError("text buffer limit exceeded");
        output += entry;
      }
      await this.save(this.options.dump, output);
    }
    if (this.options.profile !== undefined) {
      if (!this.program) throw new ProgramError("profiling requires the parsed program");
      const output = this.budget.check("# Safe Bash awk profile (execution counts)\n" + prettyAwk(this.program, this.budget, this.counts));
      await this.save(this.options.profile, output);
    }
  }

  private async save(destination: string, output: string): Promise<void> {
    const path = virtualPath(this.context, destination);
    await writeFileOutput(this.context, bytes(output), chunk => writeFuseFile(this.context.fs, path, chunk, { signal: this.context.signal }));
  }
}
