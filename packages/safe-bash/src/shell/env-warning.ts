const warned = new WeakSet<object>();

export function warnIfHostProcessEnv(env: Readonly<Record<string, string>> | undefined): void {
  const hostProcess = globalThis.process;
  if (!env || !hostProcess?.env) return;
  if (warned.has(env)) return;
  if (env !== hostProcess.env) return;
  warned.add(env);
  console.warn("[safe-bash] warning: the shell `env` is the host `process.env`. Scripts executed in this shell can read every value in it, including secrets. Pass only the variables your scripts need.");
}
