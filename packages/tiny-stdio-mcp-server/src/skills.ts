import { isJsonValue } from "toolcraft-schema";
import { isValidUri } from "./uri.js";
import { isValidMetadata } from "./metadata.js";
import { validateProtocolValue } from "./protocol-validation.js";
import type { HandlerRequestContext, Resource } from "./types.js";

export interface SkillResource { uri: string; digest: string; size: number }
export interface Skill {
  uri: string;
  frontmatter: { name: string; description: string; [key: string]: unknown };
  resources: SkillResource[] | "dynamic";
  _meta?: Record<string, unknown>;
}
export interface SkillResultMetadata {
  resultType?: "complete";
  ttlMs?: number;
  cacheScope?: "public" | "private";
  _meta?: Record<string, unknown>;
}
export interface ListSkillsResult extends SkillResultMetadata { skills: Skill[]; nextCursor?: string }
export interface GetSkillResult extends SkillResultMetadata { skill: Skill }
export interface ReadResourceDirectoryResult extends SkillResultMetadata {
  resources: Resource[];
  nextCursor?: string;
}
export interface SkillsHandlers {
  list(params: { cursor?: string }, context: HandlerRequestContext): ListSkillsResult | Promise<ListSkillsResult>;
  get(params: { uri: string }, context: HandlerRequestContext): GetSkillResult | Promise<GetSkillResult>;
  readDirectory?(params: { uri: string; cursor?: string }, context: HandlerRequestContext): ReadResourceDirectoryResult | Promise<ReadResourceDirectoryResult>;
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Preserve URI spelling while refusing traversal and ambiguous file components. */
export function isSkillFileUri(value: unknown): value is string {
  if (typeof value !== "string" || !isValidUri(value) || value.includes("?") || value.includes("#")) return false;
  const colon = value.indexOf(":");
  const rest = value.slice(colon + 1);
  try {
    const parts = (rest.startsWith("//") ? rest.slice(2) : rest.startsWith("/") ? rest.slice(1) : rest).split("/");
    return parts.every((part, index) => {
      // Native schemes such as file:///skills/demo have an empty authority.
      if (index === 0 && part === "" && parts.length > 1) return true;
      const decoded = decodeURIComponent(part);
      return decoded.length > 0 && decoded !== "." && decoded !== ".." && !decoded.includes("/") && !decoded.includes("\\") && !decoded.includes("\0");
    });
  } catch { return false; }
}

export function isSkill(value: unknown): value is Skill {
  if (!record(value) || !isJsonValue(value) || !isSkillFileUri(value.uri) || !value.uri.endsWith("/SKILL.md") ||
    !record(value.frontmatter) || typeof value.frontmatter.name !== "string" || typeof value.frontmatter.description !== "string" ||
    (value._meta !== undefined && !isValidMetadata(value._meta))) return false;
  const root = value.uri.slice(0, -"/SKILL.md".length);
  if (!isSkillFileUri(root) || decodeURIComponent(root.slice(Math.max(root.lastIndexOf("/"), root.indexOf(":")) + 1)) !== value.frontmatter.name) return false;
  if (value.resources === "dynamic") return true;
  if (!Array.isArray(value.resources)) return false;
  const seen = new Set<string>();
  for (const file of value.resources) {
    if (!record(file) || !isSkillFileUri(file.uri) || !file.uri.startsWith(root + "/") || seen.has(file.uri) ||
      !Number.isSafeInteger(file.size) || (file.size as number) < 0 || typeof file.digest !== "string" ||
      !file.digest.startsWith("sha256:") || file.digest.length !== 71 ||
      [...file.digest.slice(7)].some(char => !"0123456789abcdef".includes(char))) return false;
    seen.add(file.uri);
  }
  return seen.has(value.uri);
}

export function validateSkillsRequest(method: string, params: unknown): boolean {
  if (method !== "skills/list" && method !== "skills/get" && method !== "resources/directory/read") return false;
  if (params === undefined) return method === "skills/list";
  if (!record(params) || !isJsonValue(params) || (params.cursor !== undefined && typeof params.cursor !== "string")) return false;
  return method === "skills/list" || (isSkillFileUri(params.uri) &&
    (method !== "skills/get" || params.uri.endsWith("/SKILL.md") && isSkillFileUri(params.uri.slice(0, -"/SKILL.md".length))));
}

export function validateSkillsResult(method: string, value: unknown, uri?: string): boolean {
  if (!record(value) || !isJsonValue(value) || (value._meta !== undefined && !isValidMetadata(value._meta)) ||
    (value.nextCursor !== undefined && typeof value.nextCursor !== "string")) return false;
  if (method === "skills/list") return Array.isArray(value.skills) && value.skills.every(isSkill) &&
    new Set(value.skills.map(skill => skill.uri)).size === value.skills.length;
  if (method === "skills/get") return isSkill(value.skill) && (uri === undefined || value.skill.uri === uri);
  if (method !== "resources/directory/read" || !Array.isArray(value.resources)) return false;
  const seen = new Set<string>();
  return value.resources.every(resource => {
    if (!record(resource) || !validateProtocolValue("Resource", resource) || !isSkillFileUri(resource.uri) || seen.has(resource.uri) ||
      (resource.size !== undefined && (!Number.isSafeInteger(resource.size) || (resource.size as number) < 0))) return false;
    seen.add(resource.uri);
    return uri === undefined || (resource.uri.startsWith(uri + "/") && !resource.uri.slice(uri.length + 1).includes("/"));
  });
}
