import { describe, expect, it } from "vitest";
import { mayCopy } from "./CopyInstances";
import type { Grant } from "./api";

const grant = (action: string, instanceType: Grant["instanceType"], groupId: string | null = null): Grant => ({ action, siteId: null, groupId, instanceType });

describe("mayCopy", () => {
  const request = { siteIds: ["site"], groupIds: ["Checkout", "Payments"], from: "staging" as const, to: "production" as const };

  it("needs read on the source and edit on the target for every group", () => {
    expect(mayCopy([grant("read", "staging"), grant("edit", "production")], request)).toBe(true);
    expect(mayCopy([grant("read", "staging"), grant("edit", "production", "Checkout")], request)).toBe(false);
    expect(mayCopy([grant("edit", "production")], request)).toBe(false);
    expect(mayCopy([grant("admin", null)], request)).toBe(true);
  });

  it("refuses the same environment and an empty site list", () => {
    expect(mayCopy([grant("admin", null)], { ...request, to: "staging" })).toBe(false);
    expect(mayCopy([grant("admin", null)], { ...request, siteIds: [] })).toBe(false);
  });
});
