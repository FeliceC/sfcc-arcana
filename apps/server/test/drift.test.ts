import { describe, it, expect } from "vitest";
import { compareValues } from "../src/drift/compare";

describe("compareValues", () => {
  it("reports changed, missing and unknown values", () => {
    const r = compareValues(
      { a: "1", b: true, c: "x" },
      { a: "2", b: true, d: 5 },
    );
    expect(r).toEqual([
      { key: "a", kind: "changed", app: "1", sfcc: "2" },
      { key: "c", kind: "missing_in_sfcc", app: "x" },
      { key: "d", kind: "only_in_sfcc", sfcc: 5 },
    ]);
  });
  it("treats set values as unordered", () => {
    expect(compareValues({ s: ["a", "b"] }, { s: ["b", "a"] })).toEqual([]);
  });
  it("never copies secret values into the report", () => {
    const r = compareValues({ k: "old" }, { k: "new" }, { secretKeys: new Set(["k"]) });
    expect(r).toEqual([{ key: "k", kind: "changed" }]);
  });
  it("flags masked secrets as unverifiable", () => {
    const r = compareValues({ k: "real" }, { k: "****" }, {
      secretKeys: new Set(["k"]), isMasked: (v) => v === "****",
    });
    expect(r).toEqual([{ key: "k", kind: "secret_unverifiable" }]);
  });
});
