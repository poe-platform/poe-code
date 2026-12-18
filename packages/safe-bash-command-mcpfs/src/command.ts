import { openFuseFile, resolveFusePath, scopeFuseFileSystem } from "@poe-code/safe-fs/core";
import { compileToolArguments } from "safe-bash-command-mcp";
import { commandRuntimeIdentity, getCommandArguments, readBytes, writeBytes, type CommandDefinition, type VirtualShellPlugin } from "safe-bash-contracts";
import type { Tool, CallToolResult } from "tiny-mcp-client";
import { decoder, encoder } from "./paths.js";
import type { McpfsLimits } from "./catalog.js";

export interface McpfsCommandsOptions {
  readonly replace?: boolean;
  readonly limits?: Pick<McpfsLimits, "maxInputBytes" | "maxOutputBytes">;
}

const help = "Usage: mcpfs <tool-path> [JSON | --parameter value ...]\n       mcpfs inspect <path>\n       <search-path> <query> [--tools] [--resources] [--skills]\n\nWith no arguments, tools read a JSON object from stdin.\nUse --help for tool help and --pretty for formatted JSON output.\nUse -- before tool parameters named help or pretty.\n";

export function createMcpfsCommand(options: McpfsCommandsOptions = {}): CommandDefinition {
  const maxInput = options.limits?.maxInputBytes ?? 8 * 1024 * 1024;
  const maxOutput = options.limits?.maxOutputBytes ?? 16 * 1024 * 1024;
  for (const value of [maxInput, maxOutput]) if (value !== Infinity && (!Number.isSafeInteger(value) || value < 0)) throw new RangeError("Invalid mcpfs byte limit");
  return {
    name: "mcpfs", description: "Inspect and execute mounted MCP tools", runtimeIdentity: commandRuntimeIdentity,
    async execute(context) {
      context.signal.throwIfAborted();
      context.checkBudget?.();
      let budgetFailure: { reason: unknown } | undefined;
      const checkBudget = () => {
        if (budgetFailure) throw budgetFailure.reason;
        try { context.checkBudget?.(); }
        catch (reason) { budgetFailure = { reason }; throw reason; }
      };
      let inputSize = 0;
      let outputFailed = false;
      let inputFailed = false;
      const admit = (size: number) => {
        checkBudget();
        inputSize += size;
        try { context.inputBudget?.check(inputSize); }
        catch (error) { inputFailed = true; throw error; }
        if (inputSize > maxInput) throw new Error("MCP input byte limit exceeded");
      };
      const output = async (bytes: Uint8Array) => {
        checkBudget();
        if (bytes.length > maxOutput) throw new Error("MCP output byte limit exceeded");
        try { await writeBytes(context.stdout, bytes, context.signal); checkBudget(); }
        catch (error) { outputFailed = true; throw error; }
      };
      const args = [...getCommandArguments(context).args];
      const fs = scopeFuseFileSystem(context.fs, checkBudget, context.signal);
      context.registerCleanup?.(() => fs.destroy());
      try {
        context.signal.throwIfAborted();
        for (const arg of args) { checkBudget(); admit(encoder.encode(arg).length); }
        if (!args.length || args[0] === "--help") { await output(encoder.encode(help)); return { exitCode: 0 }; }
        const inspect = args[0] === "inspect";
        if (inspect) args.shift();
        const path = args.shift();
        if (!path) throw new Error("A mounted MCP path is required");
        const target = path.startsWith("/") ? path : `${context.cwd}/${path}`;
        if (inspect) {
          if (args.length) throw new Error("inspect accepts one path");
          const entry = await resolveFusePath(fs, target, { signal: context.signal });
          const attrs: Record<string, string> = {};
          for (const name of await fs.listxattr?.(entry.ino, { signal: context.signal }) ?? []) {
            checkBudget();
            const value = await fs.getxattr?.(entry.ino, name, { signal: context.signal });
            if (value) attrs[name] = decoder.decode(value);
          }
          if (!Object.keys(attrs).length) throw new Error("Path has no MCP metadata");
          await output(encoder.encode(JSON.stringify(attrs, null, 2) + "\n"));
          return { exitCode: 0 };
        }
        const opened = await openFuseFile(fs, target, { flag: "r", signal: context.signal });
        if (!fs.ioctl) throw new Error("Path does not support MCP execution");
        const control = async (operation: string, value: unknown) => {
          checkBudget();
          const result = await fs.ioctl!(opened.ino, opened.fh, operation, encoder.encode(JSON.stringify(value)), { signal: context.signal });
          checkBudget();
          return result;
        };
        const info = JSON.parse(decoder.decode(await control("mcpfs/inspect", {}))) as { tool?: Tool; search?: boolean };
        if (info.search) {
          const kinds = new Set<string>(), queries: string[] = [];
          let literal = false;
          for (const arg of args) {
            checkBudget();
            if (!literal && arg === "--") literal = true;
            else if (!literal && arg === "--help") { await output(encoder.encode(help)); return { exitCode: 0 }; }
            else if (!literal && ["--tools", "--resources", "--skills"].includes(arg)) kinds.add(arg.slice(2));
            else if (!literal && arg.startsWith("--")) throw new Error(`Unknown search option: ${arg}`);
            else queries.push(arg);
          }
          if (queries.length !== 1) throw new Error("Search requires one query");
          await output(await control("mcpfs/search", { query: queries[0], kinds: kinds.size ? [...kinds] : ["tools", "resources", "skills"] }));
          return { exitCode: 0 };
        }
        if (!info.tool) throw new Error("Path is not an executable MCP tool");
        checkBudget();
        const parser = compileToolArguments(info.tool);
        let pretty = false, showHelp = false, reserved = true;
        const parameters: string[] = [];
        for (let index = 0; index < args.length; index++) {
          checkBudget();
          const arg = args[index];
          if (reserved && arg === "--") { reserved = false; continue; }
          if (reserved && ["--pretty", "--pretty=true", "--pretty=false"].includes(arg)) { pretty = arg !== "--pretty=false"; continue; }
          if (reserved && arg === "--help") { showHelp = true; continue; }
          if (arg.startsWith("--")) {
            const equal = arg.indexOf("=");
            const name = arg.slice(2, equal < 0 ? undefined : equal);
            const parameter = parser.parameters.find(parameter => { checkBudget(); return parameter.name === name; });
            if (!parameter) throw new Error(`Unknown tool parameter: ${name}`);
            parameters.push(parameter.flag);
            const value = equal < 0 ? args[++index] : arg.slice(equal + 1);
            if (value === undefined) throw new Error(`Missing value for ${name}`);
            parameters.push(value);
          } else parameters.push(arg);
        }
        if (showHelp) {
          await output(encoder.encode(`${info.tool.name}\n${info.tool.description ?? ""}\n${parser.parameters.map(parameter => { checkBudget(); return `  --${parameter.name}${parameter.required ? " (required)" : ""}${parameter.description ? `  ${parameter.description}` : ""}`; }).join("\n")}\n\nInput schema:\n${JSON.stringify(info.tool.inputSchema, null, 2)}\n${info.tool.outputSchema ? `Output schema:\n${JSON.stringify(info.tool.outputSchema, null, 2)}\n` : ""}`));
          return { exitCode: 0 };
        }
        const explicitStdin = parameters.length === 1 && parameters[0] === "-";
        if (!parameters.length || explicitStdin) {
          const chunks: Uint8Array[] = [];
          let length = 0;
          for await (const chunk of readBytes(context.stdin, context.signal)) { admit(chunk.length); length += chunk.length; chunks.push(Uint8Array.from(chunk)); }
          checkBudget();
          const bytes = new Uint8Array(length);
          let offset = 0;
          for (const chunk of chunks) { checkBudget(); bytes.set(chunk, offset); offset += chunk.length; }
          checkBudget();
          const source = decoder.decode(bytes).trim();
          if (!source && explicitStdin) throw new Error("Expected a JSON object on stdin");
          parameters.splice(0, parameters.length, "--raw", source || "{}");
        } else if (parameters.length === 1 && !parameters[0].startsWith("--")) parameters.unshift("--raw");
        // Original argv and stdin bytes were admitted before adding synthetic flags.
        checkBudget();
        const params = parser.parse(parameters);
        const result = JSON.parse(decoder.decode(await control("mcpfs/call", params))) as CallToolResult;
        checkBudget();
        const text = Object.hasOwn(result, "structuredContent") ? JSON.stringify(result.structuredContent, null, pretty ? 2 : undefined) + "\n"
          : result.content.length === 1 && result.content[0].type === "text" && result.content[0].annotations === undefined && result.content[0]._meta === undefined ? result.content[0].text
            : JSON.stringify(result.content, null, pretty ? 2 : undefined) + "\n";
        checkBudget();
        await output(encoder.encode(text));
        return { exitCode: result.isError ? 1 : 0 };
      } catch (error) {
        if (budgetFailure) throw budgetFailure.reason;
        context.signal.throwIfAborted();
        if (inputFailed || outputFailed) throw error;
        checkBudget();
        // Remote failures may contain credentials or arbitrary server diagnostics.
        const message = error instanceof Error && !(error.cause) ? error.message : "MCP operation failed";
        await writeBytes(context.stderr, encoder.encode(`mcpfs: ${message}\n`).subarray(0, maxOutput), context.signal);
        return { exitCode: 1 };
      } finally { await fs.destroy(); }
    }
  };
}

export function createMcpfsCommands(options: McpfsCommandsOptions = {}): readonly CommandDefinition[] { return [createMcpfsCommand(options)]; }
export function mcpfsCommands(options: McpfsCommandsOptions = {}): VirtualShellPlugin {
  const commands = createMcpfsCommands(options), replace = options.replace ?? false;
  return { name: "mcpfs-commands", setup(host) { for (const command of commands) host.commands.register(command, { replace }); } };
}
