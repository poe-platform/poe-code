declare const require: (name: "moment-timezone") => typeof import("moment-timezone");

// Bun keeps this synchronous lookup lazy in bundles and compiled executables.
export function zone(name: string): ReturnType<typeof import("moment-timezone").tz.zone> {
  return require("moment-timezone").tz.zone(name);
}
