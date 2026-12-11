import { policy } from "./policy.js";
export function mockProvider(answer) {
  return {
    id: "mock",
    // eslint-disable-next-line no-unused-vars -- Preserve the provider's request parameter and arity.
    async requestApproval(_request) {
      if (typeof answer === "function") return policy("clone", [await answer()]);
      return policy("clone", [answer]);
    }
  };
}
