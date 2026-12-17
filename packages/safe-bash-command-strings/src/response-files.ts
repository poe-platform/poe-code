import { FsError } from "safe-bash-contracts";
import { readFuseFileStream } from "safe-bash-contracts/filesystem";
import { pathOf, UsageError } from "safe-bash-io-engine/internal";
import type { Session } from "safe-bash-text-stream-engine/stream-inspection/shared";

export async function responseArguments(session: Session): Promise<readonly string[]> {
  const pending = [...session.context.args].reverse(), args: string[] = [];
  let bytes = 0, files = 0, argumentBytes = 0;
  while (pending.length) {
    const step = session.step();
    if (step) await step;
    const argument = pending.pop()!;
    if (argument.startsWith("@") && argument.length > 1) {
      // libiberty's expandargv also caps the total number of response files.
      if (++files > 2000) throw new UsageError("too many response files");
      session.check(files, session.limits.maxFiles, "file");
      let text = "", readable = true;
      const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
      try {
        for await (const chunk of readFuseFileStream(session.context.fs, pathOf(session.context, argument.slice(1)), {
          signal: session.signal, chunkSize: Math.min(65536, session.limits.maxChunkBytes),
        })) {
          bytes += chunk.length;
          session.check(bytes, session.limits.maxArgumentBytes, "argument");
          session.check(bytes, session.limits.maxInputBytes, "input");
          const step = session.step();
          if (step) await step;
          text += decoder.decode(chunk, { stream: true });
        }
        text += decoder.decode();
      } catch (error) {
        session.signal.throwIfAborted();
        if (error instanceof FsError && error.code === "EFBIG") throw error;
        readable = false;
      }
      if (readable) {
        const expanded: string[] = [];
        let token = "", quote = "", escaped = false, started = false;
        for (const character of text) {
          const step = session.step();
          if (step) await step;
          if (character === "\0") break;
          if (escaped) { token += character; escaped = false; }
          else if (character === "\\") { escaped = true; started = true; }
          else if (quote) {
            if (character === quote) quote = "";
            else token += character;
          } else if (character === "'" || character === '"') { quote = character; started = true; }
          else if (" \t\r\n\v\f".includes(character)) {
            if (started) { expanded.push(token); token = ""; started = false; }
          } else { token += character; started = true; }
        }
        if (started) expanded.push(token);
        for (let index = expanded.length - 1; index >= 0; index--) pending.push(expanded[index]!);
        continue;
      }
    }
    argumentBytes += new TextEncoder().encode(argument).length;
    session.check(argumentBytes, session.limits.maxArgumentBytes, "argument");
    args.push(argument);
  }
  return args;
}
