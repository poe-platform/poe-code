import type { SandboxClosure } from "./values.js";
import { runResources } from "./resources.js";

export function functionString(value: SandboxClosure): string {
  if (runResources.getStore()?.functionSourceText === false) return "[object Object]";
  const source = value.sourceRange;
  if (source !== undefined) return source.text.slice(source.start, source.end);
  let name = value.boundTarget === undefined ? (value.name?.split("#").at(-1) ?? "") : "";
  let start = name.startsWith("get ") || name.startsWith("set ") ? 4 : 0;
  let end = name.length;
  if (name.startsWith("[Symbol.", start) && name.endsWith("]")) {start += 8; end--;}
  if (start >= end) name = "";
  for (let index = start; index < end; index++) {
    const code = name.charCodeAt(index);
    if (
      !(
        (code >= 65 && code <= 90) ||
        (code >= 97 && code <= 122) ||
        code === 36 ||
        code === 95 ||
        (index > start && code >= 48 && code <= 57)
      )
    ) {
      name = "";
      break;
    }
  }
  return `function ${name}() { [native code] }`;
}
