import type { Diagnostic, DiagnosticCode, Operation } from "./types.js";

export class AstError extends Error {
  constructor(readonly code: "E_AST" | "E_LIMIT", readonly path: string, message: string) {
    super(`${path}: ${message}`);
  }
}

export class PandocError extends Error implements Diagnostic {
  constructor(
    readonly code: DiagnosticCode,
    readonly operation: Operation,
    message: string,
    readonly format?: string,
    readonly location?: string
  ) {
    super(message);
    this.name = "PandocError";
  }
}

export class UnknownReaderError extends PandocError {
  constructor(operation: Operation, format: string) {
    super("E_FORMAT", operation, `Unknown input format '${format}'`, format);
  }
}

export class PandocWarningsError extends PandocError {
  constructor(operation: Operation, readonly diagnostics: readonly Diagnostic[]) {
    const first = diagnostics[0]!;
    super("E_WARNINGS", operation, `Warnings rejected: ${first.code}: ${first.message}`, first.format, first.location);
  }
}
