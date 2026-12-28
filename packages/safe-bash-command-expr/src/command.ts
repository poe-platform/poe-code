import { utf8ByteLength } from "safe-bash-byte-engine";
import { registerDefaultExecutor } from "safe-bash-contracts/command";
import { writeBytes, type CommandDefinition } from "safe-bash-contracts";
import { publicDiagnosticMessage } from "safe-bash-contracts/diagnostics";
import { escapeText } from "safe-bash-contracts/escaping";
import { RegexExecutor, RegexExecutionError, withRegexSession } from "safe-bash-regex-engine/execution/portable";
import { ExprMatchError, exprMatchCeilings } from "safe-bash-regex-engine/execution/protocol";
import { bytes, characterCount, smallInteger, truth } from "./evaluate.js";
import { Budget, ExprError, screenMatch, settings, type ExprCommandsOptions } from "./internal.js";
import { evaluateExpression } from "./syntax.js";

export type { ExprCommandsOptions, ExprLimits } from "./internal.js";

const help = "Usage: expr EXPRESSION\nTokens: | & < <= = == != >= > + - * / % :\nPrefixes: + TOKEN, length STRING, index STRING CHARS, substr STRING POS LENGTH, match STRING REGEXP\nGroup with ( EXPRESSION ). Each token is a separate argument.\nMatching uses bounded provider-driven BRE.\nUTF-8 locales match Unicode scalars. C/POSIX matching counts bytes.\n";

export function createExprCommandWithExecutor(executor: RegexExecutor, options: ExprCommandsOptions = {}): CommandDefinition {
  const limits = settings(options);
  return registerDefaultExecutor({ name: "expr", description: "Evaluate bounded integer and string expressions", async execute(context) {
    return withRegexSession(context, executor, async session => {
      context.signal.throwIfAborted();
      const budget = new Budget(context, limits);
      let output: Uint8Array;
      let exitCode = 0;
      try {
        budget.arguments();
        const option = context.args.length === 1 ? context.args[0]! : "";
        if (option.startsWith("--") && option.length > 2 && ("--help".startsWith(option) || "--version".startsWith(option))) {
          const text = "--help".startsWith(option) ? help : "expr (virtual-bash)\n";
          budget.check(utf8ByteLength(text), limits.maxOutputBytes, "output bytes");
          output = budget.encode(text);
        } else {
          const value = await evaluateExpression(context.args, budget, async (subject, pattern, unicode) => {
            budget.charge();
            screenMatch(subject, pattern, budget);
            if (budget.remaining() < 1) throw new ExprError("evaluation work limit exceeded", 3);
            const result = await session.matchExpr({ kind: "expr-match", pattern, profile: unicode ? "utf8-scalar" : "byte", limits: {
              maxPatternBytes: limits.maxRegexPatternBytes,
              maxSubjectBytes: Math.min(limits.maxStringBytes, exprMatchCeilings.maxSubjectBytes),
              maxNodes: limits.maxRegexNodes, maxDepth: limits.maxRegexDepth,
              maxSteps: Math.min(budget.remaining(), exprMatchCeilings.maxSteps),
              maxStates: limits.maxRegexStates, maxAllocatedUnits: limits.maxRegexAllocatedUnits,
            } }, subject);
            budget.charge(result.steps);
            if (result.hasCapture) {
              const start = result.capture?.start ?? 0, end = result.capture?.end ?? 0;
              budget.allocation(end - start);
              return new Uint8Array(subject.subarray(start, end));
            }
            return smallInteger(characterCount(subject.subarray(0, result.overall?.end ?? 0), budget, unicode), budget);
          }, context.args[0] === "--" ? 1 : 0);
          exitCode = truth(value, budget) ? 0 : 1;
          const result = bytes(value, budget);
          budget.check(result.length + 1, limits.maxOutputBytes, "output bytes");
          budget.charge(result.length + 1);
          output = new Uint8Array(result.length + 1);
          output.set(result);
          output[result.length] = 10;
        }
        await budget.yield();
      } catch (error) {
        context.signal.throwIfAborted();
        const projected = error instanceof ExprError || error instanceof ExprMatchError ? error.message : publicDiagnosticMessage(error, context.onInternalError);
        const detail = error instanceof ExprError || error instanceof ExprMatchError || error instanceof RegexExecutionError ? projected : "execution or output failure";
        let message: string;
        try {
          budget.check(detail.length + 7, limits.maxOutputBytes, "output bytes");
          message = escapeText(detail, "diagnostic", size => budget.check(size + 7, limits.maxOutputBytes, "output bytes"));
        } catch {
          const fallback = "expr: output bytes limit exceeded\n";
          if (utf8ByteLength(fallback) <= limits.maxOutputBytes) {
            await writeBytes(context.stderr, new TextEncoder().encode(fallback), context.signal);
          }
          return { exitCode: 3 };
        }
        await writeBytes(context.stderr, new TextEncoder().encode(`expr: ${message}\n`), context.signal);
        return { exitCode: error instanceof ExprError ? error.exitCode : error instanceof ExprMatchError && error.category !== "limit" ? 2 : 3 };
      }
      await writeBytes(context.stdout, output, context.signal);
      return { exitCode };
    });
  } }, options);
}
