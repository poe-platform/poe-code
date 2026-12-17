/** Untrusted launch settings. The host must authorize process arguments, paths,
 * environment and proxy settings before using them to launch its browser. */
export interface PlaywrightLaunchOptions {
  channel?: string;
  args?: string[];
  ignoreDefaultArgs?: boolean | string[];
  chromiumSandbox?: boolean;
  devtools?: boolean;
  downloadsPath?: string;
  env?: Record<string, string>;
  executablePath?: string;
  firefoxUserPrefs?: Record<string, string | number | boolean>;
  handleSIGHUP?: boolean;
  handleSIGINT?: boolean;
  handleSIGTERM?: boolean;
  proxy?: { server: string; bypass?: string; username?: string; password?: string };
  slowMo?: number;
  timeout?: number;
  tracesDir?: string;
}

export function parsePlaywrightLaunchOptions(value: unknown): PlaywrightLaunchOptions {
  const object = (entry: unknown): entry is Record<string, unknown> => !!entry && typeof entry === 'object' && !Array.isArray(entry);
  const strings = (entry: unknown) => Array.isArray(entry) && entry.every(item => typeof item === 'string');
  if (!object(value)) throw new Error('Invalid browser launch options');
  for (const [key, entry] of Object.entries(value)) {
    let valid: boolean;
    switch (key) {
      case 'channel': case 'downloadsPath': case 'executablePath': case 'tracesDir': valid = typeof entry === 'string'; break;
      case 'args': valid = strings(entry); break;
      case 'ignoreDefaultArgs': valid = typeof entry === 'boolean' || strings(entry); break;
      case 'chromiumSandbox': case 'devtools': case 'handleSIGHUP': case 'handleSIGINT': case 'handleSIGTERM': valid = typeof entry === 'boolean'; break;
      case 'slowMo': case 'timeout': valid = typeof entry === 'number' && Number.isFinite(entry) && entry >= 0; break;
      case 'env': valid = object(entry) && Object.values(entry).every(item => typeof item === 'string'); break;
      case 'firefoxUserPrefs': valid = object(entry) && Object.values(entry).every(item => typeof item === 'string' || typeof item === 'boolean' || typeof item === 'number' && Number.isFinite(item)); break;
      case 'proxy': valid = object(entry) && typeof entry.server === 'string' && Object.entries(entry).every(([name, item]) => ['server', 'bypass', 'username', 'password'].includes(name) && typeof item === 'string'); break;
      default: throw new Error(`Unsupported browser launch option: ${key}`);
    }
    if (!valid) throw new Error(`Invalid browser launch option: ${key}`);
  }
  return structuredClone(value) as PlaywrightLaunchOptions;
}
