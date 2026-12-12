import type { FuseFileSystem } from "@poe-platform/safe-fs/contracts";
import type { spawn } from "@poe-code/agent-spawn";
export async function openDefaultFileSystem(_root: string): Promise<FuseFileSystem> {
  throw new Error("Memory requires an injected filesystem in Workers.");
}
export const defaultSpawn: (
  ...args: Parameters<typeof spawn>
) => ReturnType<typeof spawn> = async () => {
  throw new Error("Memory requires an injected agent runner in Workers.");
};
export function countTokens(_text: string): number {
  throw new Error("Memory requires an injected countTokens function in Workers.");
}
export { createProtocolServer as createServer } from "tiny-stdio-mcp-server/core";
