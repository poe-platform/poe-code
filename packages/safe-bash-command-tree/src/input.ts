import { FsError } from "safe-bash-contracts";
import { input, lines } from "safe-bash-io-engine/internal";
import type { Arguments } from "./arguments.js";
import type { WalkBudget } from "./io.js";

export interface InputEntry {
  name: string;
  directory: boolean;
  target?: string;
  children: Map<string, InputEntry>;
}

export async function readListing(operand: string, args: Arguments, budget: WalkBudget): Promise<InputEntry> {
  const root: InputEntry = { name: operand, directory: true, children: new Map() };
  const stack = [root];
  for await (const line of lines(input(budget.context, operand === "." ? "-" : operand), 10,
    size => {
      budget.check(size, budget.limits.maxPathBytes, "path/name");
      budget.check(size, budget.remainingMetadataBytes, "metadata");
    })) {
    budget.step(line.bytes.length + 1);
    let end = line.bytes.length;
    while (end > 0 && line.bytes[end - 1] === 13) end--;
    let text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(line.bytes.subarray(0, end));
    budget.text(text);
    if (!text) continue;
    if (text.includes("\0")) throw new FsError("EINVAL", { message: "tree input contains NUL" });
    let target: string | undefined;
    const link = args.fflinks ? text.indexOf(" -> ") : -1;
    if (link >= 0) { target = text.slice(link + 4); text = text.slice(0, link); }
    let parent = root;
    let names: string[];
    let depth = 0;
    if (args.input === "tabs") {
      while (text[depth] === "\t") depth++;
      if (depth >= stack.length) throw new FsError("EINVAL", { message: "tree input skips an indentation level" });
      parent = stack[depth]!;
      parent.directory = true;
      names = [text.slice(depth)];
      stack.length = depth + 1;
    } else names = text.split("/").filter(name => name.length > 0);
    for (const [index, name] of names.entries()) {
      budget.check(++depth, budget.limits.maxDepth, "depth");
      let child = parent.children.get(name);
      if (!child) {
        budget.entry();
        budget.check(parent.children.size + 1, budget.limits.maxDirectoryEntries, "directory entry");
        child = { name, directory: false, children: new Map() };
        parent.children.set(name, child);
      }
      if (index < names.length - 1 || (args.input === "paths" && text.endsWith("/"))) child.directory = true;
      if (index === names.length - 1 && target !== undefined) child.target = target;
      parent = child;
    }
    if (args.input === "tabs") stack.push(parent);
  }
  return root;
}
