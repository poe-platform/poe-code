export * from "safe-bash-io-engine/shell/string-operations";

export function sliceScalarString(text: string, start: number, end = text.length): string {
  return detachSmallString(text.slice(start, end), text.length);
}

export function detachSmallString(sliced: string, sourceLength: number): string {
  // V8 slices can retain the whole source after the original variable is unset.
  // Copy only when retaining it would cost substantially more than the result.
  // Clone a container: Node can return primitive string clones unchanged.
  return sourceLength >= 4096 && sliced.length > 0 && sliced.length <= sourceLength / 8
    ? structuredClone({ sliced }).sliced
    : sliced;
}
