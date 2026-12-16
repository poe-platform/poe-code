import type { ResourceTemplate } from "tiny-mcp-client";
import { component, uriPath } from "./paths.js";

export interface TemplatePath {
  readonly template: ResourceTemplate;
  readonly parts: readonly (string | { readonly variable: string })[];
}

// Only complete-segment scalar expressions are filesystem names. Operators,
// modifiers and expressions embedded in literals remain discovery metadata.
export function templatePaths(templates: readonly ResourceTemplate[]): TemplatePath[] {
  const paths: TemplatePath[] = [];
  for (const template of templates) {
    let parts: string[];
    try { parts = uriPath(template.uriTemplate); } catch { continue; }
    const parsed: Array<string | { variable: string }> = [];
    for (const part of parts) {
      const value = decodeURIComponent(part);
      if (!value.includes("{") && !value.includes("}")) { parsed.push(part); continue; }
      const variable = value.slice(1, -1);
      if (!value.startsWith("{") || !value.endsWith("}") || !variable.length
        || ![...variable].every(char => char >= "a" && char <= "z" || char >= "A" && char <= "Z" || char >= "0" && char <= "9" || char === "_")) break;
      parsed.push({ variable });
    }
    if (parsed.length === parts.length && typeof parsed[0] === "string" && parsed.some(part => typeof part !== "string"))
      paths.push({ template, parts: parsed });
  }
  return paths;
}

export function templateMatches(template: TemplatePath, parts: readonly string[]): boolean {
  if (parts.length > template.parts.length || parts.join("/").length > 3000) return false;
  const values = new Map<string, string>();
  for (let index = 0; index < parts.length; index++) {
    const expected = template.parts[index], part = parts[index];
    if (typeof expected === "string") { if (expected !== part) return false; continue; }
    let value: string;
    try { value = part === "~empty" ? "" : decodeURIComponent(part); } catch { return false; }
    if (component(value) !== part) return false;
    for (let offset = 0; offset < value.length; offset++) {
      const char = value[offset];
      if (char >= "a" && char <= "z" || char >= "A" && char <= "Z" || char >= "0" && char <= "9" || "-._~".includes(char)) continue;
      if (char !== "%" || value.slice(offset + 1, offset + 3).length !== 2
        || ![...value.slice(offset + 1, offset + 3)].every(hex => "0123456789abcdefABCDEF".includes(hex))) return false;
      offset += 2;
    }
    if (values.has(expected.variable) && values.get(expected.variable) !== value) return false;
    values.set(expected.variable, value);
  }
  return true;
}

export function templateUri(template: TemplatePath, parts: readonly string[]): string {
  let uri = template.template.uriTemplate;
  for (let index = 0; index < template.parts.length; index++) {
    const part = template.parts[index];
    if (typeof part !== "string") uri = uri.split(`{${part.variable}}`).join(parts[index] === "~empty" ? "" : decodeURIComponent(parts[index]));
  }
  return uri;
}
