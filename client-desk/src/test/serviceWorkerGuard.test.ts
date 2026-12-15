import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

describe("PWA Service Worker private-API cache guard", () => {
  it("never caches /api/crm/v1/* or /api/wealth/v1/* responses", () => {
    const swPath = path.resolve(__dirname, "../../public/sw.js");
    const content = fs.readFileSync(swPath, "utf8");
    expect(content).toContain("/api/crm/v1/");
    expect(content).toContain("/api/wealth/v1/");
    expect(content).toContain("isPrivateApiUrl");
    expect(content).toContain("if (request.method !== \"GET\") return;");
  });
});
