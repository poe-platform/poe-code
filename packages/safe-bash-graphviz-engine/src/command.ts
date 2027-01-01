import { renderGraph } from "./render.js";
import { parseDotGraphs } from "@poe-code/graphviz-ast";
import {
  commandRuntimeIdentity,
  getCommandArguments,
  writeText,
  type CommandDefinition
} from "safe-bash-contracts";
import { InputByteBudget } from "safe-bash-contracts/io";
import { createOutputOperation } from "safe-bash-contracts/output";
import { registerYieldCheckpoint, runYieldCheckpoint, yieldTurn } from "safe-bash-contracts/yield";
import {
  diagnostic,
  inputReader,
  output,
  settings,
  UsageError,
  type GraphvizCommandsOptions
} from "./common.js";
/** Shared Graphviz argument dialect; each entry point supplies its default engine. */
export function layoutCommand(name: string, options: GraphvizCommandsOptions): CommandDefinition {
  const limits = settings(options);
  return {
    name,
    description: "Render DOT graphs as SVG, raster images or layout data",
    runtimeIdentity: commandRuntimeIdentity,
    async execute(context) {
      return new InputByteBudget(limits.maxInputBytes, context.inputBudget).run(
        context,
        async (context) => {
          const operation = createOutputOperation(context, { write: async () => {} });
          const owner = context;
          let budgetFailure: { reason: unknown } | undefined;
          const checkBudget = () => {
            if (budgetFailure) throw budgetFailure.reason;
            try {
              runYieldCheckpoint(owner.signal);
              owner.checkBudget?.();
            } catch (reason) {
              budgetFailure = { reason };
              void operation.abort(reason).catch(() => {});
              throw reason;
            }
          };
          registerYieldCheckpoint(operation.signal, checkBudget);
          context = {
            ...context,
            signal: operation.signal,
            checkBudget,
            stdout: operation.child(context.stdout).output
          };
          let quiet = 0;
          const retained: (() => void)[] = [];
          let memoryFailure: { reason: unknown } | undefined;
          const reserve = (bytes: number, releases: (() => void)[]) => {
            if (!Number.isSafeInteger(bytes) || bytes < 0)
              throw new UsageError("graph memory size exceeded");
            if (bytes && context.memoryBudget) {
              try {
                releases.push(context.memoryBudget.reserve(bytes));
              } catch (reason) {
                memoryFailure = { reason };
                throw reason;
              }
            }
            context.signal.throwIfAborted();
          };
          try {
            context.signal.throwIfAborted();
            checkBudget();
            const args = getCommandArguments(context).args;
            let layout = name,
              end = false,
              automatic = false,
              verbose = false,
              invertY = false,
              noLayout = 0,
              inputScale = -1;
            const formats: string[] = [],
              outfiles: string[] = [];
            const files: string[] = [];
            const attributes = {
              graph: Object.create(null) as Record<string, string>,
              node: Object.create(null) as Record<string, string>,
              edge: Object.create(null) as Record<string, string>
            };
            for (let i = 0; i < args.length; i++) {
              const arg = args[i]!;
              if (!end && arg === "--") {
                end = true;
                continue;
              }
              if (!end && (arg === "--help" || arg === "-?")) {
                await writeText(
                  context.stdout,
                  `Usage: ${name} [-Tformat[:renderer[:formatter]]] [-o FILE] [-O]\n       [-Gname[=value]] [-Nname[=value]] [-Ename[=value]] [-Kdot|neato|fdp|circo|sfdp|osage|twopi|nop|nop1|nop2|patchwork]\n       [-n[1|2]] [-s[scale]] [-q[1|2]] [-v] [-y] [FILE ...]\nFormats: svg, svg_inline, pdf, png, jpg, jpeg, webp, json, json0, dot_json, xdot_json, dot, gv, xdot, xdot1.2, xdot1.4, canon, plain, plain-ext, tk, fig, ps, ps2, eps, pic, cmap, cmapx, cmapx_np, imap, imap_np, ismap.\nOnly the listed formats and dot/neato/fdp/circo/sfdp/osage/twopi/nop/nop1/nop2/patchwork layouts are supported.\nDefault output is attributed DOT. Repeat -T and -o to select multiple outputs.\n-Tformat:renderer:formatter selects a portable renderer; -Tformat: lists choices.\nReads stdin when FILE is omitted or -. -V prints version.\n`
                );
                return { exitCode: 0 };
              }
              if (!end && arg === "-V") {
                await writeText(context.stderr, `${name} (Safe Bash Graphviz) 0.0.1\n`);
                return { exitCode: 0 };
              }
              if (!end && ["-O", "-y", "-v", "-q", "-q0", "-q1", "-q2"].includes(arg)) {
                if (arg === "-O") automatic = true;
                else if (arg === "-y") invertY = true;
                else if (arg === "-v") verbose = true;
                else quiet = arg === "-q" ? 1 : Number(arg.slice(2));
                continue;
              }
              if (!end && arg.startsWith("-n")) {
                if (!["-n", "-n1", "-n2"].includes(arg)) throw new UsageError("-n requires 1 or 2");
                noLayout = arg === "-n2" ? 2 : 1;
                continue;
              }
              if (!end && arg.startsWith("-s")) {
                inputScale = Number(arg.slice(2) || 72);
                if (!(inputScale > 0) || !Number.isFinite(inputScale))
                  throw new UsageError("-s requires a positive finite scale");
                continue;
              }
              if (!end && arg.startsWith("-") && arg !== "-") {
                const flag = arg[1]!,
                  value = arg.slice(2) || args[++i];
                if (!value) throw new UsageError(`missing value for -${flag}`);
                if (flag === "T") formats.push(value);
                else if (flag === "K") layout = value;
                else if (flag === "o") outfiles.push(value);
                else if (flag === "G" || flag === "N" || flag === "E") {
                  const eq = value.indexOf("=");
                  if (eq === 0) throw new UsageError(`expected -${flag}name[=value]`);
                  attributes[flag === "G" ? "graph" : flag === "N" ? "node" : "edge"][
                    eq < 0 ? value : value.slice(0, eq)
                  ] = eq < 0 ? "true" : value.slice(eq + 1);
                } else throw new UsageError(`unknown option: ${arg}`);
              } else files.push(arg);
            }
            if (!formats.length) formats.push("dot");
            const jobs = Array.from(
              { length: Math.max(formats.length, outfiles.length) },
              (_, index) => {
                const selector = formats[index] ?? formats.at(-1)!;
                const [format, renderer, formatter, extra] = selector.split(":");
                if (
                  ![
                    "svg",
                    "svg_inline",
                    "pdf",
                    "png",
                    "jpg",
                    "jpeg",
                    "webp",
                    "json",
                    "json0",
                    "dot_json",
                    "xdot_json",
                    "tk",
                    "fig",
                    "pov",
                    "ps",
                    "ps2",
                    "eps",
                    "pic",
                    "cmap",
                    "cmapx",
                    "cmapx_np",
                    "imap",
                    "imap_np",
                    "ismap",
                    "dot",
                    "gv",
                    "canon",
                    "plain",
                    "plain-ext",
                    "xdot",
                    "xdot1.2",
                    "xdot1.4"
                  ].includes(format!)
                )
                  throw new UsageError(`unknown format: ${format}`);
                const availableRenderer = [
                  "dot",
                  "gv",
                  "xdot",
                  "xdot1.2",
                  "xdot1.4",
                  "canon",
                  "plain",
                  "plain-ext"
                ].includes(format!)
                  ? "dot"
                  : ["tk", "fig", "pov", "pic"].includes(format!)
                    ? format
                    : ["json", "json0", "dot_json", "xdot_json"].includes(format!)
                      ? "json"
                      : ["ps", "ps2", "eps"].includes(format!)
                        ? "ps"
                        : ["cmap", "cmapx", "cmapx_np", "imap", "imap_np", "ismap"].includes(format!)
                          ? "map"
                          : "svg";
                const device = `${format}:${availableRenderer}:core`;
                if (
                  (renderer !== undefined && renderer !== availableRenderer) ||
                  (formatter !== undefined && formatter !== "core") ||
                  extra !== undefined
                )
                  throw new UsageError(`unavailable output selector: ${selector}; use ${device}`);
                return {
                  format: format!,
                  selector,
                  device,
                  outfile: outfiles[index] ?? "-",
                  chunks: [] as Uint8Array[]
                };
              }
            );
            if (!["dot", "neato", "fdp", "circo", "sfdp", "osage", "twopi", "nop", "nop1", "nop2", "patchwork"].includes(layout))
              throw new UsageError(`unsupported layout: ${layout} (choose dot, neato, fdp, circo, sfdp, osage, twopi, nop, nop1, nop2 or patchwork)`);
            const read = inputReader(context, limits);
            const outputs: { path: string; chunks: Uint8Array[] }[] = [];
            let size = 0;
            for (const file of files.length ? files : ["-"]) {
              const source = await read(file);
              const parsing: (() => void)[] = [];
              try {
                // The shared input reader owns input collection separately. Admit
                // the retained source, tokenizer and parsed graphs before parsing.
                reserve(1024 + source.length * 128, parsing);
                let graphIndex = 0;
                for (const graph of parseDotGraphs(source, { checkBudget })) {
                  // CLI defaults override declarations before the first object.
                  // The rendering API keeps its separate fallback semantics.
                  let initial = 0;
                  while (graph.statements[initial]?.kind === "attributes") {
                    checkBudget();
                    initial++;
                  }
                  for (const target of ["graph", "node", "edge"] as const)
                    if (Object.keys(attributes[target]).length)
                      graph.statements.splice(initial++, 0, {
                        kind: "attributes", target, attributes: attributes[target]
                      });
                  for (const job of jobs) {
                    await yieldTurn(context.signal);
                    if (verbose)
                      await writeText(
                        context.stderr,
                        `${name}: layout ${layout}; output ${job.device}; input ${file}\n`
                      );
                    const rendering: (() => void)[] = [];
                    let bytes: Uint8Array;
                    try {
                      bytes = await renderGraph(
                        graph,
                        job.format,
                        layout,
                        { checkBudget, ...(options.drawingStyle ? { drawingStyle: options.drawingStyle } : {}) },
                        { ...limits, maxOutputBytes: limits.maxOutputBytes - size },
                        context.signal,
                        invertY,
                        noLayout,
                        inputScale,
                        (bytes) => reserve(bytes, rendering)
                      );
                      // Transfer the result while its renderer reservation is live.
                      reserve(bytes.byteLength, retained);
                    } finally {
                      for (const release of rendering) release();
                    }
                    await yieldTurn(context.signal);
                    size += bytes.length;
                    if (size > limits.maxOutputBytes)
                      throw new UsageError("output byte limit exceeded");
                    if (automatic)
                      outputs.push({
                        path: `${file === "-" ? "noname.gv" : file}${graphIndex ? `.${graphIndex + 1}` : ""}.${job.selector.split(":").reverse().join(".")}`,
                        chunks: [bytes]
                      });
                    else if (job.outfile === "-") outputs.push({ path: "-", chunks: [bytes] });
                    else {
                      if (!job.chunks.length)
                        outputs.push({ path: job.outfile, chunks: job.chunks });
                      job.chunks.push(bytes);
                    }
                  }
                  graphIndex++;
                }
              } finally {
                for (const release of parsing) release();
              }
            }
            // Admit every concatenation before publishing any destination.
            for (const { chunks } of outputs)
              if (chunks.length > 1)
                reserve(
                  chunks.reduce((total, chunk) => total + chunk.length, 0),
                  retained
                );
            for (const { path, chunks } of outputs) {
              if (chunks.length === 1) {
                await output(context, chunks[0]!, path, limits);
                continue;
              }
              const bytes = new Uint8Array(
                chunks.reduce((total, chunk) => total + chunk.length, 0)
              );
              let offset = 0;
              for (const chunk of chunks) {
                bytes.set(chunk, offset);
                offset += chunk.length;
              }
              await output(context, bytes, path, limits);
            }
            return { exitCode: 0 };
          } catch (error) {
            if (budgetFailure) throw budgetFailure.reason;
            if (memoryFailure) throw memoryFailure.reason;
            return diagnostic(
              quiet >= 2 ? { ...context, stderr: { async write() {} } } : context,
              error
            );
          } finally {
            try {
              await operation.close();
            } finally {
              for (const release of retained) release();
            }
          }
        }
      );
    }
  };
}
