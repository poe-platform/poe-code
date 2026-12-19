export * from "safe-bash-io-engine/shell/string-operations";

export function sliceScalarString(text: string, start: number, end = text.length): string {
  const sliced = text.slice(start, end);
  // V8 slices can retain the whole source after the original variable is unset.
  // Copy only when retaining it would cost substantially more than the result.
  // Clone a container: Node can return primitive string clones unchanged.
  return text.length >= 4096 && sliced.length > 0 && sliced.length <= text.length / 8
    ? structuredClone({ sliced }).sliced
    : sliced;
}
