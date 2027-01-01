import { readFuseFileStream, writeFuseFile } from "@poe-platform/safe-fs/runtime-core";
import { collectBytes, commandRuntimeIdentity, getCommandArguments, resolvePath, writeBytes, writeFileOutput,
  type CommandDefinition, type VirtualShellPlugin } from "@poe-platform/safe-bash/contracts";
import { InputByteBudget } from "@poe-platform/safe-bash/contracts/io";
import { yieldTurn } from "@poe-platform/safe-bash/contracts/yield";
import { CircuitSimulation, circuitLimits, parseCircuit, renderCircuit, type CircuitLimits } from "safe-bash-circuit-engine";

export { CircuitSimulation, parseCircuit, renderCircuit, formatQuantity } from "safe-bash-circuit-engine";
export type { Circuit, CircuitState, CircuitRenderOptions } from "safe-bash-circuit-engine";
export type FalstadLimits = CircuitLimits;
export interface FalstadCommandsOptions {
  readonly limits?: Partial<FalstadLimits>;
  readonly replace?: boolean;
  readonly drawingStyle?: { readonly styleSvg: (svg: string) => string };
}

export function createFalstadCommand(options: FalstadCommandsOptions = {}): CommandDefinition {
  const limits = circuitLimits(options.limits);
  return {
    name: "falstad", description: "Simulate a circuit and render SVG or electrical measurements", runtimeIdentity: commandRuntimeIdentity,
    async execute(context) {
      return new InputByteBudget(limits.maxInputBytes, context.inputBudget).run(context, async context => {
        try {
          context.signal.throwIfAborted();
          const args = getCommandArguments(context).args;
          let file: string | undefined, output = "-", format = "svg", theme: "light" | "dark" = "light", time = 0, end = false;
          for (let i = 0; i < args.length; i++) {
            const arg = args[i]!;
            if (!end && arg === "--") { end = true; continue; }
            if (!end && (arg === "--help" || arg === "-h")) {
              await writeBytes(context.stdout, new TextEncoder().encode("Usage: falstad [FILE|-] [-o FILE] [--format svg|json] [--time SECONDS] [--theme light|dark]\nReads Falstad plain-text circuits from stdin or the virtual filesystem.\n"), context.signal);
              return { exitCode: 0 };
            }
            if (!end && arg.startsWith("-") && arg !== "-") {
              if (!["-o", "--format", "--time", "--theme"].includes(arg)) throw new Error(`unknown option: ${arg}`);
              const value = args[++i];
              if (value === undefined || value === "") throw new Error(`missing value for ${arg}`);
              if (arg === "-o") output = value;
              if (arg === "--format") format = value;
              if (arg === "--time") { time = Number(value); if (!Number.isFinite(time) || time < 0) throw new Error("invalid simulation time"); }
              if (arg === "--theme") { if (value !== "light" && value !== "dark") throw new Error("unknown theme"); theme = value; }
            } else { if (file !== undefined) throw new Error("expected a single input file"); file = arg; }
          }
          if (format !== "svg" && format !== "json") throw new Error(`unknown format: ${format}`);
          const input = file === undefined || file === "-" ? context.stdin
            : readFuseFileStream(context.fs, resolvePath(context.cwd, file), { signal: context.signal });
          const bytes = await collectBytes(input, { maxBytes: limits.maxInputBytes, signal: context.signal });
          await yieldTurn(context.signal);
          const circuit = parseCircuit(new TextDecoder("utf-8", { fatal: true }).decode(bytes), limits);
          const simulation = new CircuitSimulation(circuit, limits);
          const steps = Math.max(1, Math.ceil(time / circuit.timeStep - 1e-10));
          if (steps > limits.maxSteps) throw new Error("circuit step limit exceeded");
          let state = simulation.snapshot();
          const roundoff = Number.EPSILON * Math.max(time, circuit.timeStep) * 4;
          for (let i = 0; i === 0 || (state.time < time && (((circuit.flags ?? 0) & 64) || i < steps)); i++) {
            const remaining = time - state.time;
            if (i > 0 && remaining <= roundoff) break;
            if (i % 64 === 0) await yieldTurn(context.signal);
            // Follow completed time after adaptive reductions, preserving full steps across subtraction roundoff.
            state = simulation.step(time === 0 || remaining >= circuit.timeStep - roundoff ? circuit.timeStep : remaining);
          }
          const rendered = format === "svg" ? renderCircuit(circuit, state, { theme, limits, ...(options.drawingStyle && { drawingStyle: options.drawingStyle }) }) : JSON.stringify(state) + "\n";
          const result = new TextEncoder().encode(rendered);
          if (result.length > limits.maxOutputBytes) throw new Error("circuit output byte limit exceeded");
          await yieldTurn(context.signal);
          if (output === "-") await writeBytes(context.stdout, result, context.signal);
          else await writeFileOutput(context, result, bytes => writeFuseFile(context.fs, resolvePath(context.cwd, output), bytes, { signal: context.signal }));
          return { exitCode: 0 };
        } catch (error) {
          context.signal.throwIfAborted();
          if (error instanceof Error && (error.name === "BudgetExceededError" || error.name === "AbortError")) throw error;
          await writeBytes(context.stderr, new TextEncoder().encode(`falstad: ${error instanceof Error ? error.message : String(error)}\n`), context.signal);
          return { exitCode: 1 };
        }
      });
    }
  };
}
export function createFalstadCommands(options: FalstadCommandsOptions = {}): readonly CommandDefinition[] {
  return [createFalstadCommand(options)];
}
export function falstadCommands(options: FalstadCommandsOptions = {}): VirtualShellPlugin {
  const commands = createFalstadCommands(options);
  return { name: "falstad-commands", setup(host) {
    for (const command of commands) host.commands.register(command, { replace: options.replace ?? false });
  } };
}
