import { FsError, type ByteSource, type CommandContext } from "safe-bash-contracts";
import { PublicDiagnostic } from "safe-bash-contracts/diagnostics";
import { filesystemDiagnostic, input } from "safe-bash-io-engine/internal";

export function sortFileError(context: CommandContext, error: unknown, name: string, operation: string): unknown {
  context.signal.throwIfAborted();
  // Preserve pipe statuses and the caller's resource-limit diagnostics.
  if (!(error instanceof FsError) || error.code === "EPIPE" || error.code === "EFBIG" || error.code === "ECANCELED") return error;
  return new PublicDiagnostic(`${operation}: ${filesystemDiagnostic(error, context.env, name)}`);
}

export function sortInput(context: CommandContext, name: string, openFailure = "cannot read"): ByteSource {
  const source = name === "-" ? context.stdin : input(context, name);
  return { [Symbol.asyncIterator]() {
    const iterator = source[Symbol.asyncIterator]();
    return {
      async next() {
        try { return await iterator.next(); }
        catch (error) {
          const reading = name === "-" || error instanceof FsError && (error.syscall === "read" || error.code === "EISDIR" || error.syscall === undefined && error.code === "EIO");
          throw sortFileError(context, error, name, reading ? "read failed" : openFailure);
        }
      },
      async return() { return await iterator.return?.() ?? { done: true, value: undefined }; },
    };
  } };
}
