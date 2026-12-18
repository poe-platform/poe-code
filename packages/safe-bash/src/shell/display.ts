import type { Command, HereDocument, Script, Word } from "./parser.js";

const spelling = (word: Word): string => word.spelling ?? word.plain ?? "''";

class ShellDisplay {
  text = "";
  documents: HereDocument[] = [];

  newline(indent: string): void {
    this.text += "\n";
    // Heredocs belong to the next shell newline, after all operators and redirects.
    for (const document of this.documents) this.text += `${document.body}${document.delimiter}\n`;
    this.documents.length = 0;
    this.text += indent;
  }

  script(script: Script, indent: string, terminate = false): void {
    for (const [listIndex, list] of script.lists.entries()) {
      if (listIndex) this.newline(indent);
      for (const [index, pipeline] of list.pipelines.entries()) {
        if (index) this.text += ` ${list.operators[index - 1]} `;
        if (pipeline.negate) this.text += "! ";
        if (pipeline.timing) this.text += pipeline.timing === "portable" ? "time -p " : "time ";
        for (const [commandIndex, command] of pipeline.commands.entries()) {
          if (commandIndex) this.text += pipeline.commands[commandIndex - 1]!.redirects.some(redirect => redirect.implicitPipeline) ? " |& " : " | ";
          this.command(command, indent);
        }
      }
      if (list.terminator) this.text += ` ${list.terminator.operator}`;
      else if (terminate || listIndex < script.lists.length - 1) this.text += ";";
    }
  }

  command(command: Command, indent: string): void {
    const nested = `${indent}    `;
    switch (command.kind) {
      case "simple": this.text += command.words.map(spelling).join(" "); break;
      case "arithmetic": this.text += `(( ${command.source} ))`; break;
      case "conditional": this.text += `[[${command.source}]]`; break;
      case "group":
        this.text += "{ ";
        this.newline(nested);
        this.script(command.body, nested);
        this.newline(indent);
        this.text += "}";
        break;
      case "subshell":
        this.text += "( ";
        this.script(command.body, indent);
        this.text += " )";
        break;
      case "coproc":
        this.text += command.body.kind === "simple" ? "coproc " : `coproc ${command.name} `;
        this.command(command.body, indent);
        break;
      case "function":
        this.text += `${command.name} () `;
        this.newline(indent);
        this.command(command.body, indent);
        break;
      case "if":
        for (const [index, branch] of command.branches.entries()) {
          if (index) this.newline(indent);
          this.text += index ? "elif " : "if ";
          this.script(branch.condition, indent, true);
          this.text += " then";
          this.newline(nested);
          this.script(branch.body, nested, true);
        }
        if (command.otherwise) {
          this.newline(indent);
          this.text += "else";
          this.newline(nested);
          this.script(command.otherwise, nested, true);
        }
        this.newline(indent);
        this.text += "fi";
        break;
      case "while": case "until":
        this.text += `${command.kind} `;
        this.script(command.condition, indent, true);
        this.text += " do";
        this.newline(nested);
        this.script(command.body, nested, true);
        this.newline(indent);
        this.text += "done";
        break;
      case "arithmetic-for": case "for": case "select":
        this.text += command.kind === "arithmetic-for"
          ? `for (( ${command.expressions.map(expression => expression?.source ?? "").join("; ")} ));`
          : `${command.kind} ${command.name}${command.words ? ` in ${command.words.map(spelling).join(" ")}` : ""};`;
        this.newline("");
        this.text += "do";
        this.newline(nested);
        this.script(command.body, nested, true);
        this.newline(indent);
        this.text += "done";
        break;
      case "case":
        this.text += `case ${spelling(command.subject)} in`;
        for (const clause of command.clauses) {
          this.newline(nested);
          this.text += `(${clause.patterns.map(spelling).join(" | ")})`;
          this.newline(`${nested}    `);
          this.script(clause.body, `${nested}    `);
          this.newline(nested);
          if (clause.terminator !== "esac") this.text += clause.terminator;
        }
        this.newline(indent);
        this.text += "esac";
        break;
    }
    for (const redirect of command.redirects) {
      if (redirect.implicitPipeline) continue;
      const defaultDescriptor = redirect.operator.startsWith("<") ? 0 : 1;
      const descriptor = typeof redirect.descriptor === "string" ? `{${redirect.descriptor}}` : redirect.descriptor;
      this.text += ` ${descriptor === defaultDescriptor ? "" : descriptor}${redirect.operator} ${spelling(redirect.target)}`;
      if (redirect.document) this.documents.push(redirect.document);
    }
  }
}

export function scriptText(script: Script, indent: string, terminate = false): string {
  const display = new ShellDisplay();
  display.script(script, indent, terminate);
  if (display.documents.length) display.newline("");
  return display.text;
}

export function commandText(command: Command, indent: string): string {
  const display = new ShellDisplay();
  display.command(command, indent);
  if (display.documents.length) display.newline("");
  return display.text;
}

export function functionDisplay(name: string, body: Command): string {
  return `${name} () \n${commandText(body, "")}\n`;
}

// Function bodies are replaced on redefinition and shared with child states.
const exportedFunctionTexts = new WeakMap<Command, string>();

export function exportedFunctionText(body: Command): string {
  let text = exportedFunctionTexts.get(body);
  if (text === undefined) {
    text = `() \n${commandText(body, "")}`.trimEnd();
    exportedFunctionTexts.set(body, text);
  }
  return text;
}
