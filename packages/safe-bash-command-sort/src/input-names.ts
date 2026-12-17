import { decodeBytes } from "safe-bash-io-engine/byte-encoding";
import { assertInputRequirements, lines, UsageError } from "safe-bash-io-engine/internal";
import type { CommandContext } from "safe-bash-contracts";
import { sortInput } from "./io.js";
import type { SortWork } from "./work.js";

export async function* inputNames(context: CommandContext, file: string, work: SortWork): AsyncGenerator<string> {
  await assertInputRequirements(context, [file]);
  let ordinal = 0;
  for await (const line of lines(sortInput(context, file, "open failed"), 0)) {
    await work.charge(line.bytes.length + 1);
    ordinal++;
    if (!line.bytes.length) throw new UsageError(`${file}:${ordinal}: invalid zero-length file name`);
    const name = decodeBytes(line.bytes);
    if (file === "-" && name === "-") throw new UsageError("when reading file names from stdin, no file name of '-' allowed");
    await assertInputRequirements(context, [name]);
    yield name;
  }
  if (!ordinal) throw new UsageError(`no input from '${file}'`);
}
