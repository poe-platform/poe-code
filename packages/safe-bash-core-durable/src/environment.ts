import { getEnvironmentValue, type ShellValue } from 'safe-bash-contracts';

export const invocationEnvironments = new WeakMap<object, readonly { name: ShellValue; value: ShellValue }[]>();

/** Read the prepared environment, preserving byte names and duplicate entries. */
export function environmentEntries(env: Readonly<Record<string, string>>): { name: ShellValue; value: ShellValue }[] {
  const entries = invocationEnvironments.get(env);
  return entries ? entries.map(entry => ({ ...entry })) : Object.keys(env).map(name => ({ name, value: getEnvironmentValue(env, name)! }));
}
