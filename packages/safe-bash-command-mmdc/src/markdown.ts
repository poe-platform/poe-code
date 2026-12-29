import { dirname, relativePath } from "safe-bash-contracts/path";
import type { MermaidBudget } from "./contracts.js";

export function isMarkdownPath(path: string): boolean {
  return path.endsWith(".md") || path.endsWith(".markdown");
}

export function* findMermaidFencesSteps(source: string, budget: MermaidBudget) {
  budget.chargeMemoryBytes(source.length * 2);
  const fences: { start: number; end: number; source: string }[] = [];
  let opening: { marker: string; length: number; start: number; content: number; mermaid: boolean } | undefined;
  let offset = 0;
  let proseStart = 0;
  const encoder = new TextEncoder();
  while (offset < source.length) {
    yield;
    const newline = source.indexOf("\n", offset);
    const end = newline < 0 ? source.length : newline;
    const next = newline < 0 ? source.length : end + 1;
    // Opening and closing fences allow at most three leading spaces. Deeper
    // indentation is literal code (or content of the currently open fence).
    const line = source.slice(offset, end).replace(/^ {0,3}/, "").trimEnd();
    budget.chargeWork(end - offset + 1);
    const marker = line[0];
    if (marker === "`" || marker === ":" || marker === "~") {
      let length = 0;
      while (line[length] === marker) length++;
      const info = line.slice(length).trim();
      if (!opening && length >= 3 && (marker !== ":" || info === "mermaid")) {
        opening = { marker, length, start: offset, content: next, mermaid: info === "mermaid" };
      } else if (opening && marker === opening.marker && length >= opening.length && !info) {
        if (opening.mermaid) {
          budget.chargeSourceBytes(encoder.encode(source.slice(proseStart, opening.content)).byteLength);
          budget.chargeSourceBytes(encoder.encode(source.slice(offset, end)).byteLength);
          budget.chargeMemoryBytes(32);
          fences.push({ start: opening.start, end, source: source.slice(opening.content, offset) });
          proseStart = end;
        }
        opening = undefined;
      }
    }
    offset = next;
  }
  budget.chargeSourceBytes(encoder.encode(source.slice(proseStart)).byteLength);
  return fences;
}

export function markdownImage(output: string, image: string, title?: string, description?: string): string {
  const url = "./" + relativePath(dirname(output), image).split("/").map(encodeURIComponent).join("/")
    .replace(/\(/g, "%28").replace(/\)/g, "%29");
  const alt = (description || "diagram").split("").map(char => "[]\\".includes(char) ? "\\" + char : char).join("");
  const escapedTitle = title?.split("").map(char => '"\\'.includes(char) ? "\\" + char : char).join("");
  return `![${alt}](${url}${escapedTitle ? ` "${escapedTitle}"` : ""})`;
}
