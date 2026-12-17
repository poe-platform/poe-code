import { readFuseFileStream } from "@poe-code/safe-fs/runtime-core";
import { readBytes, type CommandContext } from "safe-bash-contracts";
import { PublicDiagnostic } from "safe-bash-contracts/diagnostics";
import { pathOf } from "safe-bash-compression-engine/internal";
import type { CompressionOptions } from "safe-bash-compression-engine/options";

export async function* filenames(context: CommandContext, list: NonNullable<CompressionOptions["xzFiles"]>): AsyncGenerator<string> {
  const source = list.name === undefined ? context.stdin : readFuseFileStream(context.fs, pathOf(context, list.name), { signal: context.signal });
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  let name = "";
  const label = list.name ?? "(stdin)";
  for await (const chunk of readBytes(source, context.signal)) {
    for (const character of decoder.decode(chunk, { stream: true })) {
      if (character === list.delimiter) {
        if (name) yield name === "-" ? "./-" : name;
        name = "";
      } else if (character === "\0") {
        throw new PublicDiagnostic(`${label}: Null character found when reading filenames; use '--files0' instead of '--files'`);
      } else name += character;
    }
  }
  name += decoder.decode();
  if (name) throw new PublicDiagnostic(`${label}: Unexpected end of input when reading filenames`);
}
