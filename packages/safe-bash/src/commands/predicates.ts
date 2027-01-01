import { accessFusePath } from "@poe-code/safe-fs/runtime-core";
import { compareByteArrays } from "../byte-encoding.js";
import { FsError, getCommandArguments, type CommandDefinition, type CommandHandler } from "../contracts/index.js";
import { shellValueByteLength } from "../contracts/value.js";
import { builtInDirectContextExecutors, codeOf, diagnostic, UsageError } from "./internal.js";
import { PublicDiagnostic } from "../diagnostics.js";
import { gnuInformation } from "./gnu-information.js";
import { streamPath } from "./stream-input.js";
import { assertCommandRequirements } from "../contracts/command-requirements.js";
import { predicateRequirements } from "./portable-requirements.js";
import { filePredicateMetadata, evaluateFilePredicate, type PredicateIdentity } from "./file-predicates.js";

import { variablePresence } from "./variable-presence.js";

type Predicate = () => Promise<boolean>;

const unary = new Set(["-n", "-z", "-e", "-a", "-f", "-d", "-c", "-L", "-h", "-s", "-r", "-w", "-x", "-b", "-p", "-S", "-u", "-g", "-k", "-O", "-G", "-t", "-v", "-o", "-R", "-N"]);
const binary = new Set(["=", "==", "!=", "<", ">", "-eq", "-ne", "-lt", "-le", "-gt", "-ge", "-nt", "-ot", "-ef"]);
const numeric = new Set(["-eq", "-ne", "-lt", "-le", "-gt", "-ge"]);
export const defaultPredicateExecutors = new WeakSet<CommandHandler>();

export function predicateCommands(identity: { readonly effectiveUid?: number; readonly effectiveGid?: number } = {}): CommandDefinition[] {
  for (const id of [identity.effectiveUid, identity.effectiveGid]) {
    if (id !== undefined && (!Number.isSafeInteger(id) || id < 0)) throw new TypeError("caller identity must be a nonnegative safe integer");
  }
  identity = { ...identity };
  return ["test", "["].map((name): CommandDefinition => ({ name, async execute(context) {
    const argumentValues = getCommandArguments(context);
    const args = [...argumentValues.args];
    // argc normalization removes leading syntax; retain original operand indices.
    let argumentOffset = 0;
    if (name === "[") {
      if (args.pop() !== "]") throw new UsageError("missing ']'");
    }
    // Small expressions use argc rules before recursive operator precedence.
    let negate = false;
    if (args.length === 4) {
      if (args[0] === "!") { negate = true; args.shift(); argumentOffset++; }
      else if (args[0] === "(" && args[3] === ")") { args.pop(); args.shift(); argumentOffset++; }
    }
    if (args.length === 3 && !binary.has(args[1]!)) {
      if (args[1] === "-a" || args[1] === "-o") {
        const value = args[1] === "-a" ? Boolean(args[0]) && Boolean(args[2]) : Boolean(args[0]) || Boolean(args[2]);
        return { exitCode: value !== negate ? 0 : 1 };
      }
      if (args[0] === "!") { negate = !negate; args.shift(); argumentOffset++; }
      else if (args[0] === "(" && args[2] === ")") { args.pop(); args.shift(); argumentOffset++; }
    }
    if (args.length === 2 && args[0] === "!") { negate = !negate; args.shift(); argumentOffset++; }
    if (args.length < 2) return { exitCode: Boolean(args[0]) !== negate ? 0 : 1 };
    let offset = 0;
    const number = (text: string): bigint => {
      if (!/^[ \t]*[+-]?[0-9]+[ \t]*$/u.test(text)) throw new UsageError(`integer expression expected: '${text}'`);
      const value = BigInt(text.trim());
      if (value < -9223372036854775808n || value > 9223372036854775807n) throw new UsageError(`integer expression expected: '${text}'`);
      return value;
    };
    const primary = (): Predicate => {
      const token = args[offset++];
      if (token === undefined) throw new UsageError("argument expected");
      // A short group treats operator-looking strings as operands by argc.
      if (args.length > 3 && token === "(" && args[offset + 1] === ")") {
        const value = Boolean(args[offset]);
        offset += 2;
        return async () => value;
      }
      if (token === "(" && args[offset] === "!" && args[offset + 2] === ")") {
        const value = !args[offset + 1];
        offset += 3;
        return async () => value;
      }
      const leftLength = token === "-l" && numeric.has(args[offset + 1] ?? "");
      const left = leftLength ? args[offset++]! : token;
      const leftIndex = argumentOffset + offset - 1;
      const operator = args[offset];
      // With only two tokens, an operator-looking operand belongs to the unary test.
      if (offset + 1 < args.length && operator !== undefined && binary.has(operator)) {
        offset++;
        const rightLength = numeric.has(operator) && args[offset] === "-l";
        if (rightLength) offset++;
        const rightIndex = argumentOffset + offset;
        const right = args[offset++];
        if (right === undefined) throw new UsageError("binary operator requires two operands");
        if (numeric.has(operator)) {
          // Bash validates every numeric operand, including skipped logical terms.
          const leftNumber = leftLength ? BigInt(shellValueByteLength(argumentValues.values[leftIndex]!)) : number(left);
          const rightNumber = rightLength ? BigInt(shellValueByteLength(argumentValues.values[rightIndex]!)) : number(right);
          return async () => {
            if (operator === "-eq") return leftNumber === rightNumber;
            if (operator === "-ne") return leftNumber !== rightNumber;
            if (operator === "-lt") return leftNumber < rightNumber;
            if (operator === "-le") return leftNumber <= rightNumber;
            if (operator === "-gt") return leftNumber > rightNumber;
            return leftNumber >= rightNumber;
          };
        }
        return async () => {
          if (["=", "==", "!=", "<", ">"].includes(operator)) {
            const order = compareByteArrays(argumentValues.bytes(leftIndex)!, argumentValues.bytes(rightIndex)!);
            if (operator === "=" || operator === "==") return order === 0;
            if (operator === "!=") return order !== 0;
            return operator === "<" ? order < 0 : order > 0;
          }
          return evaluateFilePredicate(context, operator, argumentValues.values[leftIndex]!, argumentValues.values[rightIndex]!);
        };
      }
      // A final word is a string test, even when it names a unary operator.
      if (unary.has(token) && offset < args.length) {
        const operandValue = argumentValues.values[argumentOffset + offset]!;
        const operand = args[offset++]!;
        return async () => {
          if (token === "-n") return operand !== "";
          if (token === "-z") return operand === "";
          if (token === "-v") {
            const present = context.shellPredicates && variablePresence.get(context.shellPredicates);
            if (!present) throw new UsageError("variable predicate requires shell state");
            return present(operand);
          }
          if (["-R", "-o", "-t"].includes(token)) {
            const state = context.shellPredicates;
            if (!state) throw new FsError("ENOTSUP", { message: "caller shell predicate state is unavailable" });
            if (token === "-R") return state.reference(operand);
            if (token === "-o") return state.option(operand);
            const descriptor = Number(operand);
            return /^[ \t]*[+]?[0-9]+[ \t]*$/u.test(operand) && Number.isSafeInteger(descriptor) && descriptor >= 0 && state.terminal(descriptor);
          }
          if (["-r", "-w", "-x"].includes(token)) {
            assertCommandRequirements(context, predicateRequirements, ["access"]);
            try {
              await accessFusePath(context.fs, streamPath(context, operandValue), token === "-r" ? 4 : token === "-w" ? 2 : 1, { signal: context.signal });
              return true;
            }
            catch (error) { context.signal.throwIfAborted(); if (["ENOENT", "ENOTDIR", "EACCES", "EPERM", "ELOOP", "EROFS"].includes(codeOf(error) ?? "")) return false; throw error; }
          }
          if (["-b", "-p", "-S", "-u", "-g", "-k", "-O", "-G", "-N"].includes(token)) {
            return evaluateFilePredicate(context, token, operandValue, undefined, context.capabilities?.predicateIdentity as PredicateIdentity | undefined ?? identity);
          }
          const stat = await filePredicateMetadata(context, operandValue, token === "-L" || token === "-h");
          if (!stat) return false;
          if (token === "-f") return stat.type === "file";
          if (token === "-c") return stat.type === "character";
          if (token === "-d") return stat.type === "directory";
          if (token === "-L" || token === "-h") return stat.type === "symlink";
          if (token === "-s") return stat.size > 0;
          return true;
        };
      }
      return async () => token !== "";
    };
    type Expression = { kind: "atom"; evaluate: Predicate } | { kind: "not"; inner: Expression }
      | { kind: "or"; groups: Expression[][] };
    type Frame = { groups: Expression[][]; negate: boolean; pendingNot: boolean; binaryOffset: number };
    const frames: Frame[] = [{ groups: [[]], negate: false, pendingNot: false, binaryOffset: args.length === 3 ? 0 : -1 }];
    let expecting = true;
    while (true) {
      context.signal.throwIfAborted();
      const frame = frames[frames.length - 1]!;
      const token = args[offset];
      if (expecting) {
        const shortGroup = token === "(" && (args.length > 3 && args[offset + 2] === ")"
          || args[offset + 1] === "!" && args[offset + 3] === ")");
        if (!shortGroup && (token === "!" || token === "(")
          && !(offset === frame.binaryOffset && binary.has(args[offset + 1]!))) {
          offset++;
          if (token === "!") frame.pendingNot = !frame.pendingNot;
          else {
            // A binary operator cannot consume the closing delimiter of a two-argument group.
            if (args[offset + 2] === ")" && binary.has(args[offset + 1]!)
              && args[offset] !== "!" && !unary.has(args[offset]!)) {
              throw new UsageError(`${args[offset]}: unary operator expected`);
            }
            // Bash 5.3 applies argc rules to groups of up to four operands.
            // Scan past the first operand, which may itself be a literal paren.
            let binaryOffset = -1;
            for (let end = offset + 1, depth = 1; end < args.length && end <= offset + 4; end++) {
              if (args[end] === ")") depth--;
              else if (args[end] === "(") depth++;
              if (depth !== 0) continue;
              if (end - offset === 3) binaryOffset = offset;
              else if (end - offset === 4 && args[offset] === "!") binaryOffset = offset + 1;
              break;
            }
            frames.push({ groups: [[]], negate: frame.pendingNot, pendingNot: false, binaryOffset });
            frame.pendingNot = false;
          }
          continue;
        }
        let expression: Expression = { kind: "atom", evaluate: primary() };
        if (frame.pendingNot) expression = { kind: "not", inner: expression };
        frame.pendingNot = false;
        frame.groups[frame.groups.length - 1]!.push(expression);
        expecting = false;
      } else if (token === "-a" || token === "-o") {
        offset++;
        if (token === "-o") frame.groups.push([]);
        expecting = true;
      } else if (frames.length > 1) {
        if (args[offset++] !== ")") throw new UsageError("missing ')'");
        frames.pop();
        let expression: Expression = frame.groups.length === 1 && frame.groups[0]!.length === 1
          ? frame.groups[0]![0]! : { kind: "or", groups: frame.groups };
        if (frame.negate) expression = { kind: "not", inner: expression };
        const parent = frames[frames.length - 1]!;
        parent.groups[parent.groups.length - 1]!.push(expression);
      } else break;
    }
    if (offset !== args.length) throw new UsageError(`unexpected argument '${args[offset]}'`);
    type Evaluation = { expression: Expression; group: number; term: number; conjunction?: boolean; disjunction?: boolean };
    const pending: Evaluation[] = [{ expression: { kind: "or", groups: frames[0]!.groups }, group: 0, term: 0 }];
    let result = false;
    while (pending.length) {
      context.signal.throwIfAborted();
      const current = pending[pending.length - 1]!;
      const expression = current.expression;
      if (expression.kind === "atom") { result = await expression.evaluate(); pending.pop(); }
      else if (expression.kind === "not") {
        if (current.term++) { result = !result; pending.pop(); }
        else pending.push({ expression: expression.inner, group: 0, term: 0 });
      } else {
        const group = expression.groups[current.group]!;
        // Unlike [[, test/[ evaluate every term once, in source order.
        // Keep the Boolean accumulators separate so -v selector effects survive.
        if (current.term > 0) current.conjunction = (current.conjunction ?? true) && result;
        if (current.term === group.length) {
          current.disjunction = (current.disjunction ?? false) || current.conjunction!;
          current.group++;
          current.term = 0;
          current.conjunction = true;
        }
        if (current.group === expression.groups.length) { result = current.disjunction!; pending.pop(); }
        else pending.push({ expression: expression.groups[current.group]![current.term++]!, group: 0, term: 0 });
      }
    }
    return { exitCode: result !== negate ? 0 : 1 };
  } })).map(command => {
    const execute: CommandHandler = async context => {
      try {
        context.signal.throwIfAborted();
        return await gnuInformation(command.name, context) ?? await command.execute(context);
      }
      catch (error) {
        context.signal.throwIfAborted();
        // Variable-presence evaluation can throw shell control failures. Only
        // command diagnostics become statuses; the shell must handle the rest.
        if (!(error instanceof PublicDiagnostic || error instanceof FsError)) throw error;
        if (error instanceof FsError && error.code === "EPIPE") return { exitCode: 141 };
        await diagnostic(context, error);
        return { exitCode: error instanceof UsageError ? 2 : 1 };
      }
    };
    builtInDirectContextExecutors.add(execute);
    defaultPredicateExecutors.add(execute);
    return { ...command, execute, filesystemRequirements: predicateRequirements };
  });
}
