import {PagedStorage} from "@poe-code/safe-fs/storage";
import { PandocError } from "./errors.js";
import {htmlImageSources, type HtmlImageSource} from "./html.js";
import {renderedDocumentMetadata} from "./metadata.js";
import type {Inline} from "./ast-types.js";
import type { Document, ResourceFileSystem, WriteOptions } from "./types.js";
import type { ExecutionContext } from "./execution.js";

export interface ResourceOrigin { readonly base?: string; readonly source?: string }
// Weak parser sidecars survive the SDK read/write seam without retaining documents
// or sharing acquired bytes, media bags, permissions or budgets across invocations.
const targetOrigins = new WeakMap<object, ResourceOrigin>();
const missing = (error: unknown): boolean => typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";

/** Iterate components without a path-sized split array. */
function* pathComponents(path: string): Generator<string> {
  for (let start = 0;;) {
    const end = path.indexOf("/", start);
    if (end < 0) {yield path.slice(start); return;}
    yield path.slice(start, end);
    start = end + 1;
  }
}

function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const unit = value.charCodeAt(index);
    if (unit < 32 || unit === 127) return true;
  }
  return false;
}

function encodeResourcePath(path: string): string {
  let result = "", first = true;
  for (const part of pathComponents(path)) {
    if (!first) result += "/";
    result += encodeURIComponent(part);
    first = false;
  }
  return result;
}

/** VFS path spelling, deliberately independent of URI decoding. */
export function resourceDirectory(path: string, cwd = "/"): string {
  if (!path || path.includes("\\") || path.includes(":") || path.includes("\0") || path.startsWith("~"))
    throw new PandocError("E_OPTION", "convert", "Invalid resource directory");
  let result = "";
  for (const part of pathComponents(path.startsWith("/") ? path : `${cwd}/${path}`)) {
    if (part === "..") throw new PandocError("E_OPTION", "convert", "Resource directories cannot traverse parents");
    if (part && part !== ".") result += "/" + part;
  }
  return result || "/";
}

export function localResourceTarget(url: string, context: ExecutionContext): {name: string; suffix: string} {
  const split = [url.indexOf("?"), url.indexOf("#")].filter(n => n >= 0);
  const end = split.length ? Math.min(...split) : url.length;
  const raw = url.slice(0, end);
  const path = new LocalResourcePath(context);
  path.append(raw);
  return {name: path.finish(), suffix: url.slice(end)};
}

/** Retain only the normalized name and the component crossing a chunk boundary. */
export class LocalResourcePath {
  private name = "";
  private pending = "";
  units = 0;
  constructor(private readonly context: ExecutionContext) {}

  append(chunk: string): void {
    if ((!this.units && (chunk.startsWith("/") || chunk.startsWith("~"))) || chunk.includes(":") || chunk.includes("\\"))
      this.context.fail("E_CAPABILITY", "Only relative local image resources are supported");
    this.units += chunk.length;
    let start = 0;
    for (;;) {
      const end = chunk.indexOf("/", start);
      if (end < 0) {this.pending += chunk.slice(start); return;}
      this.component(this.pending + chunk.slice(start, end));
      this.pending = "";
      start = end + 1;
    }
  }

  private component(component: string): void {
    const context = this.context;
    context.checkpoint();
    let decoded: string;
    try {decoded = decodeURIComponent(component);} catch {return context.fail("E_CAPABILITY", "Invalid image URI escape");}
    if (decoded.includes("/") || decoded.includes("\\") || decoded.includes(":") || hasControlCharacter(decoded))
      context.fail("E_CAPABILITY", "Invalid image resource component");
    if (!decoded || decoded === ".") return;
    if (decoded === "..") {
      if (!this.name) context.fail("E_CAPABILITY", "Image resource escapes its search directory");
      this.name = this.name.slice(0, Math.max(0, this.name.lastIndexOf("/")));
    } else this.name += (this.name ? "/" : "") + decoded;
  }

  finish(): string {
    if (!this.units) this.context.fail("E_CAPABILITY", "Only relative local image resources are supported");
    this.component(this.pending);
    this.pending = "";
    if (!this.name || this.name.startsWith("~")) this.context.fail("E_CAPABILITY", "Invalid image resource name");
    return this.name;
  }
}

function mediaKeyBasename(key: string, context: ExecutionContext): string {
  // Media keys are literal names, not percent-encoded URIs.
  if (!key || key.startsWith("/") || key.startsWith("~") || key.includes("\\") || key.includes(":") || hasControlCharacter(key))
    context.fail("E_CAPABILITY", "Unsafe embedded resource key");
  for (const part of pathComponents(key)) {
    if (!part || part === "." || part === "..") context.fail("E_CAPABILITY", "Unsafe embedded resource key");
  }
  return key.slice(key.lastIndexOf("/") + 1);
}

export async function inspectResourcePath(fs: ResourceFileSystem, path: string, context: ExecutionContext): Promise<string | undefined> {
  let current = "/";
  const components = pathComponents(path);
  for (;;) {
    context.checkpoint();
    const type = (await context.call(async () => {
      try {return await fs.lstat(current, context.signal ? {signal: context.signal} : {});}
      catch (error) {if (missing(error)) return undefined; throw error;}
    }))?.type;
    if (type === undefined) return undefined;
    if (type === "symlink") context.fail("E_CAPABILITY", "Symlink image and extraction paths are unsupported");
    let next = components.next();
    while (!next.done && !next.value) next = components.next();
    if (next.done) return type;
    if (type !== "directory") context.fail("E_IO", "Resource ancestor is not a directory");
    current = (current === "/" ? "" : current) + "/" + next.value;
  }
}

type ResourceData = {bytes: Uint8Array} | {position: number; length: number};
type ResourceEntry = {path: string} & ResourceData;

/** Invocation-local media bag. URI spellings map to VFS keys; extracted names
 * are allocated separately and percent encoded only when written back as URLs. */
export class ResourceSession {
  readonly origins = targetOrigins;
  private readonly bag = new Map<string, ResourceEntry>();
  private readonly names = new Set<string>();
  private readonly plans: ResourceEntry[] = [];
  private storage: PagedStorage | undefined;
  private destination: string | undefined;
  private search: readonly string[] | undefined;
  constructor(private readonly context: ExecutionContext) {}

  private allocate(basename: string, data: ResourceData): ResourceEntry {
    if (!basename || basename === "." || basename === "..") this.context.fail("E_CAPABILITY", "Invalid extraction basename");
    let name = basename;
    const dot = basename.lastIndexOf(".");
    for (let n = 2; this.names.has(name); n++) {
      this.context.checkpoint();
      name = dot > 0 ? `${basename.slice(0, dot)}-${n}${basename.slice(dot)}` : `${basename}-${n}`;
    }
    this.names.add(name);
    const entry = {path: this.destination === undefined ? name : `${this.destination === "/" ? "" : this.destination}/${name}`, ...data};
    this.context.charge("references", 1);
    this.context.charge("retainedBytes", entry.path.length * 2 + 64);
    this.plans.push(entry);
    return entry;
  }

  configure(options: WriteOptions, collectSearch = true): void {
    const cwd = resourceDirectory(this.context.context.resourceCwd ?? "/");
    if (options.resourcePath !== undefined) {
      if (!Array.isArray(options.resourcePath) || !options.resourcePath.length || options.resourcePath.some(p => typeof p !== "string")) this.context.fail("E_OPTION", "resourcePath requires directories");
      if (collectSearch) this.search = options.resourcePath.map(p => resourceDirectory(p, cwd));
      // Retained conversions validate here and snapshot into caller storage later.
      else for (const path of options.resourcePath) resourceDirectory(path, cwd);
    }
    if (options.extractMedia !== undefined) {
      if (typeof options.extractMedia !== "string") this.context.fail("E_OPTION", "extractMedia requires a directory");
      this.destination = resourceDirectory(options.extractMedia, cwd);
      if (!this.context.context.resourceFiles) this.context.fail("E_CAPABILITY", "Media extraction requires a configured VFS");
    }
  }

  async prepare(document: Document, lossy: boolean, embedImages = false, rawHtmlImages = false): Promise<Document> {
    if (this.destination === undefined && (!embedImages || !this.context.context.resourceFiles || this.context.resources)) return document;
    const fs = this.context.context.resourceFiles!;
    const ctx = this.context;
    const metadata = rawHtmlImages ? await renderedDocumentMetadata(document.metadata, ctx) : document.metadata;
    const embedded = new Map<string, Uint8Array>();
    const imageResources = new Map<string, Uint8Array>();
    const embeddedEntries = new Map<string, ResourceEntry>();
    const rawImages = new WeakMap<object, (HtmlImageSource & {image: Extract<Inline, {t: "Image" | "Link"}>})[]>();
    for (const resource of document.resources) {
      if (this.destination !== undefined) mediaKeyBasename(resource.id, ctx);
      const previous = embedded.get(resource.id);
      if (previous) {
        if (embedImages) ctx.fail("E_RESOURCE", "Duplicate embedded resource id");
        if (previous.length !== resource.bytes.length) ctx.fail("E_RESOURCE", "Conflicting embedded resource keys");
        for (let i = 0; i < previous.length; i++) {
          ctx.checkpoint();
          if (previous[i] !== resource.bytes[i]) ctx.fail("E_RESOURCE", "Conflicting embedded resource keys");
        }
      } else embedded.set(resource.id, resource.bytes);
    }
    const validate = async (value: unknown): Promise<void> => {
      await ctx.cooperate();
      if (!value || typeof value !== "object" || value instanceof Uint8Array) return;
      if (rawHtmlImages && "t" in value && (value.t === "RawInline" || value.t === "RawBlock")) {
        const raw = value as {t: "RawInline" | "RawBlock"; c: readonly [string, string]};
        if (raw.c[0] === "html" || raw.c[0] === "html5") {
          const targets = [];
          for (const target of await htmlImageSources(raw.c[1], ctx)) {
            ctx.charge("references", 1);
            ctx.charge("retainedBytes", 128);
            const image: Extract<Inline, {t: "Image" | "Link"}> = {t: "Image", c: [["", [], []], [], [target.source, ""]]};
            const origin = this.origins.get(raw.c);
            if (origin) this.origins.set(image.c[2], origin);
            targets.push({...target, image});
            await validate(image);
          }
          rawImages.set(value, targets);
        }
      }
      if ("t" in value && value.t === "Image") {
        const image = value as Extract<import("./ast-types.js").Inline, {t: "Image" | "Link"}>;
        const url = image.c[2][0];
        if (this.destination === undefined && embedImages && /^data:image\/(?:png|jpe?g|gif|bmp|x-ms-bmp|tiff?);base64,/i.test(url) && !embedded.has(url)) {
          const comma = url.indexOf(",");
          let raw: string;
          try {raw = atob(url.slice(comma + 1));} catch {throw new PandocError("E_RESOURCE", "convert", "Invalid base64 image resource");}
          const bytes = new Uint8Array(raw.length); for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
          ctx.charge("resources", 1);
          ctx.charge("resourceBytes", bytes.length);
          ctx.charge("retainedBytes", bytes.length);
          embedded.set(url, bytes);
        }
        if (!embedded.has(url)) {
          localResourceTarget(url, ctx);
          if (!this.search) resourceDirectory(this.origins.get(image.c[2])?.base ?? ctx.context.resourceCwd ?? "/");
        }
      }
      for (const child of Object.values(value)) await validate(child);
    };
    await validate(document.blocks);
    await validate(metadata);
    if (this.destination !== undefined) {
      const destinationType = await inspectResourcePath(fs, this.destination, ctx);
      if (destinationType !== undefined && destinationType !== "directory") ctx.fail("E_IO", "Extraction destination is not a directory");
    }
    for (const [key, bytes] of embedded) {
      const dot = key.lastIndexOf(".");
      const extension = dot > key.lastIndexOf("/") ? key.slice(dot) : "";
      const entry = this.allocate(this.destination === undefined ? `resource${extension}` : mediaKeyBasename(key, ctx), {bytes});
      embeddedEntries.set(key, entry);
      if (embedImages) {
        const id = encodeResourcePath(entry.path);
        ctx.charge("references", 1);
        ctx.charge("retainedBytes", id.length * 2 + 64);
        imageResources.set(id, bytes);
      }
    }
    const visit = async (value: unknown, path: string): Promise<unknown> => {
      await ctx.cooperate();
      if (value === null || typeof value !== "object" || value instanceof Uint8Array) return value;
      const targets = rawImages.get(value);
      if (targets?.length) {
        const raw = value as {t: "RawInline" | "RawBlock"; c: readonly [string, string]};
        const parts = [];
        let offset = 0;
        for (const target of targets) {
          const image = await visit(target.image, path) as Extract<Inline, {t: "Image" | "Link"}>;
          const source = image.c[2][0].replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
          const part = raw.c[1].slice(offset, target.start) + `src="${source}"`;
          ctx.charge("retainedBytes", part.length * 2);
          parts.push(part);
          offset = target.end;
        }
        const tail = raw.c[1].slice(offset);
        ctx.charge("retainedBytes", tail.length * 2);
        parts.push(tail);
        const source = parts.join("");
        ctx.charge("retainedBytes", source.length * 2);
        return {...value, c: [raw.c[0], source]};
      }
      if ("t" in value && value.t === "Image") {
        const image = value as Extract<import("./ast-types.js").Inline, {t: "Image" | "Link"}>;
        const [url, title] = image.c[2];
        const origin = this.origins.get(image.c[2]) ?? {};
        const location = origin.source ? `${origin.source}:${path}` : path;
        const embeddedBytes = embedded.get(url);
        const target = embeddedBytes ? {name: url, suffix: ""} : localResourceTarget(url, ctx);
        const defaultRoots = [resourceDirectory(origin.base ?? ctx.context.resourceCwd ?? "/")];
        if (origin.base && ctx.context.resourceCwd) {
          const cwdRoot = resourceDirectory(ctx.context.resourceCwd);
          if (!defaultRoots.includes(cwdRoot)) defaultRoots.push(cwdRoot);
        }
        const roots = embeddedBytes ? [] : this.search ?? defaultRoots;
        let entry = embeddedEntries.get(url);
        for (const root of entry ? [] : roots) {
          const key = `${root === "/" ? "" : root}/${target.name}`;
          entry = this.bag.get(key);
          if (entry) break;
          const type = await inspectResourcePath(fs, key, ctx);
          if (type === undefined) continue;
          if (type !== "file") ctx.fail("E_CAPABILITY", "Image resource is not a regular file");
          ctx.charge("resources", 1);
          const working = ctx.context.workingFiles;
          const backed = !embedImages && working && fs.writeStream;
          if (backed && !this.storage) {
            const cacheBytes = working.cacheBytes;
            if (cacheBytes !== undefined && (!Number.isSafeInteger(cacheBytes) || cacheBytes < 16384 || cacheBytes % 16384))
              ctx.fail("E_OPTION", "Working storage cacheBytes must be a positive multiple of 16384");
            if (!working.directory.startsWith("/")) ctx.fail("E_OPTION", "Working storage requires an absolute caller filesystem directory");
            const storage = new PagedStorage({fs: working.fs, cwd: working.directory, env: {}, signal: ctx.signal ?? new AbortController().signal}, cacheBytes === undefined ? undefined : cacheBytes / 16384);
            ctx.onClose(() => storage.close());
            this.storage = storage;
          }
          const position = backed ? this.storage!.allocate(0) : 0;
          const chunks: Uint8Array[] = [];
          let length = 0;
          const readOptions = ctx.signal ? {signal: ctx.signal} : {};
          await ctx.call(async () => {
            // Keep factory creation and source enrollment in one capability call.
            const producer = fs.readStream ? fs.readStream(key, readOptions) : (async function* () {
              if (!fs.readFile) ctx.fail("E_CAPABILITY", "VFS requires explicit resource reads");
              let bytes: Uint8Array;
              const maxBytes = ctx.remaining("resourceBytes");
              try {bytes = await fs.readFile!(key, {...readOptions, ...(maxBytes === Infinity ? {} : {maxBytes})});}
              catch (error) {
                if (typeof error === "object" && error !== null && "code" in error && error.code === "EFBIG") ctx.fail("E_LIMIT", "resourceBytes: VFS bounded read refused");
                throw error;
              }
              yield bytes;
            })();
            await ctx.consume(producer, async bytes => {
              if (backed) await this.storage!.append(bytes);
              else {ctx.charge("references", 1); chunks.push(bytes);}
              length += bytes.length;
            }, ["resourceBytes"]);
          });
          let data: ResourceData;
          if (backed) data = {position, length};
          else {
            ctx.charge("retainedBytes", length);
            const bytes = new Uint8Array(length);
            let offset = 0;
            for (const chunk of chunks) {bytes.set(chunk, offset); offset += chunk.length; await ctx.cooperate();}
            data = {bytes};
          }
          entry = this.allocate(target.name.slice(target.name.lastIndexOf("/") + 1), data);
          this.bag.set(key, entry);
          break;
        }
        if (!entry) {
          if (!lossy) throw new PandocError("E_RESOURCE", ctx.operation, `Missing image resource: ${url}`, undefined, location);
          ctx.report({code: "W_RESOURCE_MISSING", operation: ctx.operation, message: `Missing image resource: ${url}`, location});
          return image;
        }
        const outputUrl = encodeResourcePath(entry.path) + target.suffix;
        if (embedImages && !imageResources.has(outputUrl)) {
          ctx.charge("references", 1);
          ctx.charge("retainedBytes", outputUrl.length * 2 + 64);
          if ("bytes" in entry) imageResources.set(outputUrl, entry.bytes);
          else ctx.fail("E_INTERNAL", "Embedded resource requires bytes");
        }
        return {...image, c: [image.c[0], await visit(image.c[1], `${path}.c[1]`), [outputUrl, title]]};
      }
      if (Array.isArray(value)) {const result = []; for (let i = 0; i < value.length; i++) result.push(await visit(value[i], `${path}[${i}]`)); return result;}
      const result: Record<string, unknown> = {};
      for (const [key, child] of Object.entries(value)) result[key] = await visit(child, `${path}.${key}`);
      return result;
    };
    const prepared = {...document, blocks: await visit(document.blocks, "$.blocks"), metadata: {...document.metadata, ...await visit(metadata, "$.metadata") as object}} as Document;
    if (this.destination !== undefined) for (const entry of this.plans) if (await inspectResourcePath(fs, entry.path, ctx) !== undefined) ctx.fail("E_IO", `Extraction destination already exists: ${entry.path}`);
    return embedImages ? {...prepared, resources: [...imageResources].map(([id, bytes]) => ({id, bytes}))} : prepared;
  }

  async publish(): Promise<void> {
    if (this.destination === undefined || !this.plans.length) return;
    const ctx = this.context;
    const fs = ctx.context.resourceFiles!;
    const options = ctx.signal ? {signal: ctx.signal} : {};
    await ctx.call(() => fs.mkdir(this.destination!, {...options, recursive: true}));
    for (const entry of this.plans) {
      // Recheck after preflight and request exclusive creation. Ancestor authority
      // remains with the provider; this is not a filesystem transaction.
      if (await inspectResourcePath(fs, entry.path, ctx) !== undefined) ctx.fail("E_IO", "Extraction destination changed after preflight");
      if ("bytes" in entry) await ctx.call(() => fs.writeFile(entry.path, entry.bytes, {...options, flag: "wx"}));
      else {
        const storage = this.storage!;
        let consumed = false;
        const chunks = (async function* () {
          for (let offset = 0; offset < entry.length; offset += 16384) {
            ctx.checkpoint();
            yield await storage.read(entry.position + offset, Math.min(16384, entry.length - offset));
            await ctx.cooperate();
          }
          consumed = true;
        })();
        try {
          await ctx.call(() => fs.writeStream!(entry.path, chunks, {...options, flag: "wx"}));
          if (!consumed) ctx.fail("E_IO", "Resource publisher returned before consuming output");
        } finally {await chunks.return(undefined);}
      }
    }
  }
}
