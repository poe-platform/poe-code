import { types } from "#safe-js-platform";

const domExceptionDiagnostics = {
  name: Object.getOwnPropertyDescriptor(DOMException.prototype, "name")?.get,
  message: Object.getOwnPropertyDescriptor(DOMException.prototype, "message")?.get
};

export function readHostErrorDiagnostic(error: object, key: "name" | "message", fallback: string): string {
  let current: object | null = error;
  while (current !== null && !types.isProxy(current)) {
    const descriptor = Object.getOwnPropertyDescriptor(current, key);
    if (descriptor !== undefined) {
      if (descriptor.get !== undefined && descriptor.get === domExceptionDiagnostics[key]) {
        try { return Reflect.apply(descriptor.get, error, []) as string; } catch { return fallback; }
      }
      return "value" in descriptor && typeof descriptor.value === "string" ? descriptor.value : fallback;
    }
    current = Object.getPrototypeOf(current);
  }
  return fallback;
}
