import { withRemoteMcpClient, type RemoteMcpServer, type SchemaFetchOptions } from "safe-bash-command-mcp";
import type { Resource, ResourceTemplate, Skill, Tool, McpClient } from "tiny-mcp-client";
import { component, encoder, uriPath } from "./paths.js";

export interface McpFsServer extends RemoteMcpServer { readonly resources?: readonly string[] }
export interface McpfsLimits {
  readonly maxCatalogBytes?: number;
  readonly maxNodes?: number;
  readonly maxPages?: number;
  readonly maxInputBytes?: number;
  readonly maxOutputBytes?: number;
  readonly maxResourceBytes?: number;
  readonly maxCacheBytes?: number;
  readonly maxCacheEntries?: number;
  readonly maxOpenFiles?: number;
  readonly maxOpenBytes?: number;
  readonly maxConcurrentRequests?: number;
}
export interface McpFileSystemOptions extends SchemaFetchOptions {
  readonly servers: readonly McpFsServer[];
  readonly limits?: McpfsLimits;
}
export interface FileData {
  readonly server: McpFsServer;
  readonly uri?: string;
  readonly tool?: Tool;
  readonly digest?: string;
  readonly size?: number;
  readonly frontmatter?: Skill["frontmatter"];
  readonly name: string;
  readonly description?: string;
  mimeType?: string;
}
export interface CatalogEntry { readonly path: string[]; readonly data: FileData }
export interface Catalog { readonly entries: CatalogEntry[]; readonly metadata: object; readonly templates?: readonly ResourceTemplate[] }
export type CatalogKind = "tools" | "files";

export async function discover(server: McpFsServer, kind: CatalogKind, options: SchemaFetchOptions,
  charge: (value: unknown) => void, maxPages: number): Promise<Catalog> {
  const entries: CatalogEntry[] = [];
  const toolNames = new Set<string>();
  const addTool = (tool: Tool) => {
    if (toolNames.has(tool.name)) throw new Error("Duplicate MCP tool name");
    toolNames.add(tool.name);
    if (toolNames.size > (options.maxTools ?? Infinity)) throw new Error("MCP tool limit exceeded");
    charge(tool); entries.push({ path: ["tools", component(tool.name)], data: { server, tool, name: tool.name, description: tool.description } });
  };
  if (kind === "tools" && server.tools !== undefined) {
    for (const tool of server.tools) addTool(tool);
    return { entries, metadata: { instructions: server.instructions } };
  }
  return withRemoteMcpClient(server, options, async (client, _limits, connection) => {
    const templates: ResourceTemplate[] = [];
    const cursors = new Set<string>();
    let pages = 0;
    async function each<T>(request: (cursor?: string) => Promise<{ values: readonly T[]; nextCursor?: string }>, receive: (value: T) => void) {
      cursors.clear();
      let cursor: string | undefined;
      do {
        if (++pages > maxPages) throw new Error("MCP catalog page limit exceeded");
        const page = await request(cursor);
        for (const value of page.values) receive(value);
        cursor = page.nextCursor;
        if (cursor !== undefined) {
          charge(cursor);
          if (cursors.has(cursor)) throw new Error("MCP catalog pagination cycle");
          cursors.add(cursor);
        }
      } while (cursor !== undefined);
    }
    if (kind === "tools") {
      if (connection.capabilities.tools !== undefined) await each(async cursor => {
        const page = await client.listTools(cursor === undefined ? {} : { cursor }, { signal: options.signal });
        return { values: page.tools, nextCursor: page.nextCursor };
      }, addTool);
    } else {
      const files = new Map<string, FileData>();
      const skillFiles = new Set<string>();
      const skillUris = new Set<string>();
      const manifests = new Map<string, Set<string>>();
      const dynamic: string[] = [];
      const resource = (value: Omit<Resource, "name"> & { name?: string }) => {
        charge(value);
        if (value.mimeType === "inode/directory") return;
        const previous = files.get(value.uri);
        files.set(value.uri, { ...previous, server, uri: value.uri, name: previous?.frontmatter?.name ?? value.name ?? value.uri,
          description: previous?.frontmatter?.description ?? value.description, mimeType: value.mimeType, size: previous?.size ?? value.size });
        if (value.uri.startsWith("skill://")) skillFiles.add(value.uri);
      };
      if (connection.capabilities.resources !== undefined) await each(async cursor => {
        const page = await client.listResources(cursor === undefined ? {} : { cursor }, { signal: options.signal });
        return { values: page.resources, nextCursor: page.nextCursor };
      }, resource);
      if (connection.capabilities.resources !== undefined) await each(async cursor => {
        try {
          const page = await client.listResourceTemplates(cursor === undefined ? {} : { cursor }, { signal: options.signal });
          return { values: page.resourceTemplates, nextCursor: page.nextCursor };
        } catch (error) {
          if (cursor === undefined && error instanceof Error && "code" in error && error.code === -32601) return { values: [] };
          throw error;
        }
      }, template => { charge(template); templates.push(template); });
      for (const uri of server.resources ?? []) if (!files.has(uri)) resource({ uri, name: uri });
      const extension = connection.capabilities.extensions?.["io.modelcontextprotocol/skills"];
      if (extension !== undefined) await each(async cursor => {
        const page = await client.listSkills(cursor === undefined ? {} : { cursor }, { signal: options.signal });
        return { values: page.skills, nextCursor: page.nextCursor };
      }, skill => {
        charge(skill);
        if (skillUris.has(skill.uri)) throw new Error("Duplicate MCP skill URI");
        skillUris.add(skill.uri);
        if (skill.resources === "dynamic") {
          const directory = skill.uri.slice(0, -"/SKILL.md".length);
          charge(directory); dynamic.push(directory);
        }
        else manifests.set(skill.uri.slice(0, -"SKILL.md".length), new Set(skill.resources.map(file => file.uri)));
        for (const file of skill.resources === "dynamic" ? [{ uri: skill.uri }] : skill.resources) {
          const previous = files.get(file.uri);
          if ("digest" in file && previous?.digest !== undefined && (previous.digest !== file.digest || previous.size !== file.size))
            throw new Error("Conflicting MCP skill manifests");
          files.set(file.uri, { ...previous, server, ...file, name: previous?.name ?? file.uri,
            ...(file.uri === skill.uri ? { frontmatter: skill.frontmatter, name: skill.frontmatter.name, description: skill.frontmatter.description } : {}) });
          skillFiles.add(file.uri);
        }
      });
      if (extension?.directoryRead === true) {
        const visited = new Set<string>();
        while (dynamic.length) {
          const uri = dynamic.pop()!;
          if (visited.has(uri)) continue;
          const directory = `${uri}/`;
          let covered = false;
          for (let end = directory.indexOf("/"); !covered && end !== -1; end = directory.indexOf("/", end + 1))
            covered = manifests.has(directory.slice(0, end + 1));
          if (covered) continue;
          visited.add(uri);
          await each(async cursor => {
            const page = await client.readResourceDirectory({ uri, ...(cursor === undefined ? {} : { cursor }) }, { signal: options.signal });
            return { values: page.resources, nextCursor: page.nextCursor };
          }, child => {
            if (child.mimeType === "inode/directory") { charge(child.uri); dynamic.push(child.uri); }
            else { resource(child); skillFiles.add(child.uri); }
          });
        }
      }
      for (const [uri, data] of files) {
        const parts = uriPath(uri);
        entries.push({ path: ["resources", ...parts], data });
        let admitted = skillFiles.has(uri);
        for (let end = uri.indexOf("/"); admitted && end !== -1; end = uri.indexOf("/", end + 1)) {
          const manifest = manifests.get(uri.slice(0, end + 1));
          if (manifest !== undefined && !manifest.has(uri)) admitted = false;
        }
        if (admitted)
          entries.push({ path: ["skills", ...(uri.startsWith("skill://") ? parts.slice(1) : ["~scheme", ...parts])], data });
      }
    }
    const metadata = { serverInfo: connection.serverInfo, capabilities: connection.capabilities, instructions: server.instructions ?? connection.instructions, ...(kind === "files" ? { resourceTemplates: templates } : {}) };
    charge(metadata);
    return { entries, metadata, templates };
  });
}

export function catalogBytes(value: unknown): number { return encoder.encode(JSON.stringify(value)).length; }
export type ResourceReadResult = Awaited<ReturnType<McpClient["readResource"]>>;
