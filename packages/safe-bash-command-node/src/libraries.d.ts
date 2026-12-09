declare module '#node-bundled-libraries' {
  export function loadBundledLibrary(name: string): Promise<string | undefined>;
  export function loadBundledLibraryExports(name: string): Promise<string[] | undefined>;
}
