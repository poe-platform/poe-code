export function nextHttpPage(headers: Readonly<Record<string, string>>, current: string): string | undefined {
  const link = Object.entries(headers).find(([key]) => key.toLowerCase() === "link")?.[1];
  for (const part of link?.split(",") ?? []) {
    const [target, ...parameters] = part.trim().split(";");
    if (parameters.some(parameter => parameter.trim() === 'rel="next"') && target?.startsWith("<") && target.endsWith(">")) {
      const next = new URL(target.slice(1, -1), current);
      if (next.origin !== new URL(current).origin) throw new Error("GitHub pagination changed HTTP origin");
      return next.href;
    }
  }
  return undefined;
}
