import { structuredPatch } from "diff";
import stringWidth from "fast-string-width";
import type { Options } from "./options.js";

interface Diagnostic {
  file: string;
  range: { start: { line: number; column: number }; end: { line: number; column: number } };
  ruleId?: string;
  severity?: string;
  message?: string;
  note?: string | null;
}

export function diagnosticTitle(row: Diagnostic): string {
  const severity = row.severity === "hint" ? "help" : row.severity === "info" ? "note" : row.severity;
  return `${severity}[${row.ruleId}]: ${row.message}\n`;
}

export function* diagnosticOutput(lines: readonly string[], row: Diagnostic, options: Options): Generator<string> {
  const { start, end } = row.range;
  const width = String(end.line + 1).length;
  const gutter = " ".repeat(width + 1);
  const display = (line: string) => line.split("\t").join("    ").split("\r").join("");
  const column = (line: number, col: number) => stringWidth(display(Array.from(lines[line] ?? "").slice(0, col).join("")));
  yield diagnosticTitle(row);
  yield `${gutter}┌─ ${row.file}:${start.line + 1}:${start.column + 1}\n`;
  const multiline = start.line !== end.line;
  yield `${gutter}│${multiline ? "  " : ""}\n`;
  for (let line = start.line; line <= end.line; line++) {
    if (line === start.line + options.before + 1 && end.line - options.after - line > 1) {
      yield `${gutter}· │\n`;
      line = end.line - options.after;
    }
    const prefix = `${String(line + 1).padStart(width)} │ `;
    if (multiline) yield `${prefix}${line === start.line ? "╭" : "│"} ${display(lines[line] ?? "")}\n`;
    else {
      yield `${prefix}${display(lines[line] ?? "")}\n`;
      yield `${gutter}│ ${" ".repeat(column(line, start.column))}${"^".repeat(Math.max(1, column(line, end.column) - column(line, start.column)))}\n`;
    }
  }
  if (multiline) yield `${gutter}│ ╰${"─".repeat(Math.max(1, column(end.line, end.column)))}^\n`;
  if (row.note) {
    yield `${gutter}│\n`;
    yield `${gutter}= ${row.note.split("\n").join("\n" + gutter + "  ")}\n`;
  }
  yield "\n";
}

export function* diffOutput(source: string, rewritten: string, options: Options): Generator<string> {
  // Bound expensive comparisons of unrelated lines.
  const patch = structuredPatch("", "", source, rewritten, undefined, undefined, {
    context: options.before || 3, timeout: 1000
  });
  if (!patch) throw new Error("diff time limit exceeded");
  for (const hunk of patch.hunks) {
    let oldLine = hunk.oldStart, newLine = hunk.newStart;
    const width = String(Math.max(oldLine + hunk.oldLines - 1, newLine + hunk.newLines - 1)).length;
    const blank = " ".repeat(width);
    yield `@@ -${oldLine - 1},${hunk.oldLines} +${newLine - 1},${hunk.newLines} @@\n`;
    for (const line of hunk.lines) {
      if (line.startsWith("\\")) continue;
      const kind = line[0]!;
      const left = kind === "+" ? blank : String(oldLine++).padEnd(width);
      const right = kind === "-" ? blank : String(newLine++).padEnd(width);
      yield `${left} ${right}│${kind}${line.slice(1)}\n`;
    }
  }
}
