import { cosString } from "@poe-code/pdf-ast";

/** PDF name-tree keys use unsigned byte order, not locale or Unicode order. */
export function compareAttachmentPaths(left: string, right: string): number {
  const a = cosString(left.slice(left.lastIndexOf("/") + 1)).bytes;
  const b = cosString(right.slice(right.lastIndexOf("/") + 1)).bytes;
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    if (a[i] !== b[i]) return a[i]! - b[i]!;
  }
  return a.length - b.length;
}
