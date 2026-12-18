import type { CommandContext } from "safe-bash-contracts";
import { Budget, ProgramError, write } from "safe-bash-io-engine/commands/text-programs/shared";
import { quoteAwk } from "./awk-quote.js";
import type { Statement } from "./awk-syntax.js";
import { AwkArray, type Value } from "./awk-values.js";

export class AwkDebugQuit extends Error {}

/** A batch debugger consumes only the supplied virtual command file. */
export class AwkDebugger {
  private readonly commands: string[];
  private cursor = 0;
  private started = false;
  private stepping = false;
  private stepDepth = Infinity;
  private readonly breaks = new Set<number>();
  constructor(private readonly context: CommandContext, private readonly budget: Budget,
    private readonly source: string, commands: string, private readonly locations: ReadonlyMap<Statement, number>) {
    this.commands = commands.split("\n");
  }

  async observe(statement: Statement, variables: ReadonlyMap<string, Value>, locals: ReadonlyMap<string, Value> | undefined, depth: number): Promise<void> {
    if (statement.kind === "block") return;
    if (this.stepping && depth <= this.stepDepth || this.breaks.has(this.locations.get(statement) ?? 0)) {
      if (!await this.resume(variables, locals, depth)) throw new AwkDebugQuit();
    }
  }

  async resume(variables: ReadonlyMap<string, Value>, locals?: ReadonlyMap<string, Value>, depth = 0, finished = false): Promise<boolean> {
    while (this.cursor < this.commands.length) {
      const action = this.commands[this.cursor++]!.trim();
      this.budget.step(action.length + 1);
      if (!action || action.startsWith("#")) continue;
      const space = action.indexOf(" ");
      const verb = space < 0 ? action : action.slice(0, space);
      const argument = space < 0 ? "" : action.slice(space + 1).trim();
      switch (verb) {
        case "q": case "quit": return false;
        case "r": case "run":
          if (this.started) throw new ProgramError("batch debugging supports a single run");
          this.started = true; this.stepping = false; return true;
        case "c": case "continue": case "s": case "step": case "n": case "next":
          if (!this.started || finished) throw new ProgramError("debugger program is not running");
          if (argument) throw new ProgramError(`${verb} does not accept a count in batch debugging`);
          this.stepping = verb !== "c" && verb !== "continue";
          this.stepDepth = verb === "n" || verb === "next" ? depth : Infinity;
          return true;
        case "b": case "break": {
          const line = Number(argument);
          if (!Number.isSafeInteger(line) || line < 1 || ![...this.locations].some(([node, location]) => (this.budget.step(), node.kind !== "block" && location === line))) throw new ProgramError(`no executable statement at line '${argument}'`);
          this.breaks.add(line); break;
        }
        case "clear": this.breaks.clear(); break;
        case "l": case "list": {
          if (argument) throw new ProgramError("batch list displays the complete program");
          let output = "";
          for (const [index, line] of this.source.split("\n").entries()) {
            this.budget.step(line.length + 1);
            output = this.budget.check(output + `${index + 1}\t${line}\n`);
          }
          await write(this.context, output); break;
        }
        case "p": case "print": {
          const value = locals?.get(argument) ?? variables.get(argument);
          if (!value) throw new ProgramError(`debugger variable '${argument}' is not defined`);
          await this.display(argument, value); break;
        }
        case "i": case "info":
          if (argument === "variables" || argument === "locals") {
            for (const [name, value] of argument === "locals" ? locals ?? new Map<string, Value>() : variables) {
              this.budget.step(); await this.display(name, value);
            }
          } else if (argument === "breakpoints") {
            for (const line of this.breaks) { this.budget.step(); await write(this.context, this.budget.check(`breakpoint at line ${line}\n`)); }
          } else throw new ProgramError(`unsupported debugger info '${argument}'`);
          break;
        default: throw new ProgramError(`unsupported batch debugger command '${action}'`);
      }
    }
    return false;
  }

  private async display(name: string, value: Value): Promise<void> {
    const display = value instanceof AwkArray ? `array, ${value.entries.size} elements`
      : value.kind === "number" ? String(value.number) : value.kind === "unset" ? '""' : quoteAwk(value.text, this.budget);
    await write(this.context, this.budget.check(`${name} = ${display}\n`));
  }
}
