import {
  basename,
  FsError,
  iterateFuseDirectory,
  joinPath,
  pathOf,
  statFusePath,
  type CommandContext
} from "safe-bash-contracts";
import { yieldTurn } from "safe-bash-contracts/yield";
import { UsageError } from "safe-bash-graphviz-engine";
import { Pattern } from "safe-bash-regex-engine";
import { Budget } from "safe-bash-regex-engine/text/budget";
import type { SvgoLimits } from "./index.js";

export async function isDirectory(context: CommandContext, path: string): Promise<boolean> {
  if (path === "-") return false;
  try {
    return (
      (
        await statFusePath(context.fs, pathOf(context, path), {
          signal: context.signal,
          followFinal: false
        })
      ).type === "directory"
    );
  } catch (error) {
    if (!(error instanceof FsError) || error.code !== "ENOENT") throw error;
    return path.endsWith("/");
  }
}

export async function collectInputs(
  context: CommandContext,
  inputs: readonly string[],
  outputs: readonly string[],
  folder: string | undefined,
  recursive: boolean,
  exclusions: readonly string[],
  limits: SvgoLimits
): Promise<{ input: string; output: string }[]> {
  const patterns = exclusions.map(
    (source) =>
      new Pattern(source, true, false, "jq", "", {
        maxPatternInstructions: limits.maxLayoutCost
      })
  );
  const budget = new Budget(context, { maxSteps: Math.max(1, limits.maxLayoutCost) });
  const jobs: { input: string; output: string }[] = [];
  let entries = 0;
  const admit = () => {
    if (++entries > limits.maxEntries) throw new UsageError("directory entry limit exceeded");
  };
  const folders: { input: string; output: string }[] = [];
  if (folder !== undefined) folders.push({ input: folder, output: outputs[0] ?? folder });
  const outputDirectory = outputs.length === 1 && (await isDirectory(context, outputs[0]!));
  for (let i = 0; i < inputs.length; i++) {
    admit();
    const input = inputs[i]!;
    const directory = await isDirectory(context, input);
    const output =
      outputDirectory && input !== "-"
        ? directory
          ? input
          : joinPath(outputs[0]!, basename(input))
        : (outputs[i] ?? input);
    (directory ? folders : jobs).push({ input, output });
  }
  for (const root of folders) {
    const pending = [root];
    const before = jobs.length;
    while (pending.length) {
      const current = pending.pop()!;
      await yieldTurn(context.signal);
      for await (const entry of iterateFuseDirectory(context.fs, pathOf(context, current.input), {
        signal: context.signal,
        maxEntries: limits.maxEntries - entries,
        maxBytes: limits.maxInputBytes
      })) {
        admit();
        await yieldTurn(context.signal);
        const name = new TextDecoder("utf-8", { fatal: true }).decode(entry.name);
        const next = {
          input: joinPath(current.input, name),
          output: joinPath(current.output, name)
        };
        if (entry.type === "directory") {
          if (recursive) pending.push(next);
        } else if (entry.type === "file" || entry.type === "symlink") {
          if (!name.toLowerCase().endsWith(".svg")) continue;
          let excluded = false;
          for (const pattern of patterns) {
            if (await pattern.find(name, budget)) {
              excluded = true;
              break;
            }
          }
          if (!excluded) jobs.push(next);
        }
      }
    }
    if (jobs.length === before)
      throw new UsageError(`No SVG files have been found in '${root.input}' directory.`);
  }
  return jobs;
}
