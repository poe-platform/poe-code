import { cooperationCases } from "./command-cooperation.fixture.js";
import { createHtmlqCommand } from "safe-bash-command-htmlq";
import { beforeEach, expect, vi } from "vitest";
import { PagedStorage, PagedStorageCache } from "@poe-code/safe-fs/storage";

beforeEach(context => {
  const cache = new PagedStorageCache(2), append = PagedStorage.prototype.append;
  vi.spyOn(PagedStorage.prototype, "append").mockImplementation(function (this: PagedStorage, ...args) {
    Reflect.set(this, "cache", cache);
    return append.apply(this, args);
  });
  context.onTestFinished(() => expect(cache.residentBytes).toBe(0));
});

cooperationCases([
  ["htmlq", createHtmlqCommand, ["p"], "<p>hello</p>".repeat(2000), {}]
]);
