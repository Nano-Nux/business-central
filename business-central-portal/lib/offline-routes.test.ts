import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { offlineRecord } from "./offline-routes";

const app = new URL("../app/", import.meta.url);
const pages = readdirSync(app, { recursive: true, encoding: "utf8" })
  .filter((file) => file.endsWith("page.tsx"))
  .map((file) => `/${file.replaceAll("\\", "/")}`.replace(/\/\([^)]+\)/g, ""))
  .map((file) => file.replace(/\/page\.tsx$/, "") || "/");

describe("screens available offline", () => {
  it("saves every screen that has a fixed address", () => {
    const worker = readFileSync(new URL("../public/sw.js", import.meta.url), "utf8");
    const missing = pages.filter(
      (page) => !page.includes("[") && page !== "/" && !worker.includes(`"${page}"`),
    );
    expect(missing).toEqual([]);
  });

  it("opens every record screen from saved data", () => {
    const unknown = pages
      .filter((page) => page.includes("["))
      .filter((page) => !offlineRecord(page.replace(/\[\w+\]/, "abc")));
    expect(unknown).toEqual([]);
  });
});
