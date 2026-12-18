import type { Invocation } from "./arguments.js";
import type { Resources } from "./resources.js";

/** Filter explicit operands before acquisition, using only bounded filename work. */
export function filterExtensions(invocation: Invocation, resources: Resources): void {
  if (!invocation.extensionFilters.length) return;
  resources.admit("retained", invocation.extensionFilters.length * 128);
  const extensions = new Map<string, boolean>();
  let exclusive = false;
  for (const { extension, include } of invocation.extensionFilters) {
    resources.admit("work", extension.length * 4 + 1);
    resources.admit("retained", extension.length * 6);
    extensions.set((extension.startsWith(".") ? extension.slice(1) : extension).toUpperCase(), include);
    exclusive ||= include;
  }
  let kept = 0;
  for (const file of invocation.files) {
    resources.admit("work", file.length * 6 + 1);
    resources.admit("retained", file.length * 6);
    const dot = file.lastIndexOf(".");
    const extension = dot > file.lastIndexOf("/") ? file.slice(dot + 1).toUpperCase() : "";
    if (extensions.get(extension) ?? extensions.get("*") ?? !exclusive) invocation.files[kept++] = file;
  }
  invocation.files.length = kept;
}
