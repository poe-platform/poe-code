declare module '#node-bundled-libraries' {
  export function loadBundledLibrary(name: string): Promise<string | undefined>;
}
