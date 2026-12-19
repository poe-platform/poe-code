/** A circular saved stack with one empty slot for the current directory. */
export interface DirectoryStack {
  readonly entries: string[];
  // The head slot stays empty; saved paths start immediately after it.
  readonly head: number;
  readonly bytes: number;
}

export function directoryStackEntry(stack: DirectoryStack, index: number): string | undefined {
  if (index < 0 || index >= stack.entries.length - 1) return undefined;
  return stack.entries[(stack.head + index + 1) % stack.entries.length];
}

export function* directoryStackEntries(stack: DirectoryStack): IterableIterator<string> {
  for (let index = 0; index < stack.entries.length - 1; index++) yield directoryStackEntry(stack, index)!;
}
