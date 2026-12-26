export function runNativeOracle(command: string, args: readonly string[], options?: {
  reviewed?: boolean;
  cwd?: string;
  input?: string | Uint8Array;
  timeout?: number;
}): Promise<{ status: number; stdout: Buffer; stderr: Buffer }>;
