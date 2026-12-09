export interface OwnedWebDavEntry {
  readonly storage: object;
  readonly resource: object;
}

export interface OwnedWebDavResource extends OwnedWebDavEntry {
  readonly identifier: string;
}

const responses = new WeakMap<Response, ReadonlyMap<string, OwnedWebDavResource>>();
export function registerOwnedResourceResponse(response: Response, entries: ReadonlyMap<string, OwnedWebDavResource>): void {
  if (responses.has(response)) throw new TypeError("resource response already registered");
  responses.set(response, new Map(entries));
}

export function ownedResponseIdentifier(response: Response, path: string): string | undefined {
  return responses.get(response)?.get(path)?.identifier;
}

export function resourceIdentifier(value: string): string {
  if (!/^[A-Za-z][A-Za-z0-9+.-]*:[^\s<>"{}|\\^`]+$/.test(value) || /%(?![0-9A-Fa-f]{2})/.test(value)
    || /[^\x21-\x7e]/.test(value)) throw new Error("invalid DAV:resource-id URI");
  new URL(value);
  if (/^urn:uuid:/i.test(value)) {
    if (!/^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) {
      throw new Error("invalid DAV:resource-id UUID");
    }
    return value.toLowerCase();
  }
  return value;
}

