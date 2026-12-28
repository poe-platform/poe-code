import type { ByteSource } from "safe-bash-contracts/io";
import { inferDelimiter, parseArguments, type Arguments } from "./argv.js";
import { Budget, XanError } from "./budget.js";
import { emitted, textRow } from "./cells.js";
import { prepareRows } from "./commands.js";
import { Scanner } from "./csv.js";
import { expressions } from "./expression.js";
import { InputScope, managedOutput, outputOperation, preflight, publish } from "./io.js";
import { parseSelection } from "./selector.js";
import { Writer } from "./writer.js";

export async function* evaluateExpression(args: Arguments, budget: Budget, writer: Writer): ByteSource {
  const names = args.options!.get("headers")?.split(",");
  const values = args.options!.get("row")?.split(",");
  const header = names ?? (values ?? [""]).map(() => "");
  const row = values ?? header.map(() => "");
  if (header.length !== row.length) throw new XanError("headers and row must have the same number of columns");
  budget.hold((header.length + row.length) * 64);
  const scanner = new Scanner((async function* () {
    yield* textRow(header, writer, budget);
    yield* textRow(row, writer, budget);
  })(), 44, "eval", budget);
  const first = await scanner.next();
  let record;
  try {
    record = await scanner.next();
    const compiled = await expressions(args.operand!, first, false, budget);
    if (compiled.length !== 1) throw new XanError("eval requires one expression");
    yield* emitted(await writer.text(String(compiled[0]!.evaluate(record!)) + "\n"), budget);
  } finally { first?.free(); record?.free(); await scanner.close(); }
}

export async function pipelineRows(args: Arguments, scope: InputScope, budget: Budget): Promise<ByteSource> {
  const stdinScript = args.options!.has("file") && args.operand === "-";
  let text = args.options!.has("file") ? await scope.expression(stdinScript ? scope.context.stdin : args.operand!) : args.operand!;
  budget.bound("maxSelectorBytes", await budget.textSize(text));
  budget.hold(text.length * 4);
  text = text.replaceAll("\r\n", "\n");
  const steps: string[][] = [];
  let words: string[] = [], word = "", quote = "", started = false;
  const flush = (): void => {
    if (started) { budget.hold(32); words.push(word); word = ""; started = false; }
  };
  const finish = (): void => {
    flush();
    if (words[0] === "xan") words.shift();
    if (!words.length) throw new XanError("empty pipeline step");
    if (words[0] === "run") throw new XanError("nested run pipelines are unsupported");
    budget.add("maxSelectorNodes", 1); budget.hold(32); steps.push(words); words = [];
  };
  for (let offset = 0; offset < text.length; offset++) {
    budget.work();
    const char = text[offset]!;
    if (char === "\\" && quote !== "'") {
      const next = text[++offset];
      if (next === undefined) throw new XanError("unfinished pipeline escape");
      if (quote === '"' && !"\"\\$`\n".includes(next)) word += "\\";
      if (next !== "\n") { word += next; started = true; }
    } else if (quote) {
      if (char === quote) quote = "";
      else word += char;
    } else if (char === "'" || char === '"') { quote = char; started = true; }
    else if (char === "|") finish();
    else if (" \t\r\n".includes(char)) flush();
    else if (char === "#" && !started) {
      while (offset < text.length && text[offset] !== "\n") { offset++; budget.work(); }
    } else { word += char; started = true; }
    const checkpoint = budget.checkpoint(); if (checkpoint) await checkpoint;
  }
  if (quote) throw new XanError("unterminated pipeline quote");
  finish();
  if (args.inputs[0] !== "-") steps[0]!.push(args.inputs[0]!);
  let source: ByteSource = stdinScript ? { async *[Symbol.asyncIterator]() {} } : scope.context.stdin;
  for (const step of steps) {
    const parsed = await parseArguments(step, scope.context.cwd, budget);
    const context = { ...scope.context, stdin: source };
    const child = new InputScope(context, budget);
    scope.own(child.close);
    const selection = (parsed.command === "select" || parsed.command === "drop") && !parsed.help && !parsed.evaluate && !parsed.evaluateFile
      ? await parseSelection(parsed.selection, budget) : undefined;
    if (selection && parsed.command === "drop") selection.complement = !selection.complement;
    const destination = parsed.help ? undefined : await preflight(context, parsed, budget);
    const outputDelimiter = parsed.options?.get("output-delimiter");
    const delimiter = outputDelimiter === "\\t" ? 9 : outputDelimiter?.charCodeAt(0);
    if (outputDelimiter !== undefined && (outputDelimiter !== "\\t" && outputDelimiter.length !== 1 || delimiter! < 1 || delimiter! > 127 || [10, 13, 34].includes(delimiter!))) throw new XanError("invalid output delimiter");
    const prepared = managedOutput(await prepareRows(parsed, selection, child, budget, new Writer(delimiter ?? inferDelimiter(parsed.output ?? "-"), budget)), child, budget);
    if (destination) {
      const operation = outputOperation(context, true);
      try { await publish(context, destination, prepared, operation, budget); }
      finally { await operation.close(); }
      source = { async *[Symbol.asyncIterator]() {} };
    } else source = prepared;
  }
  return source;
}
