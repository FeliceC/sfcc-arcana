import { describe, expect, it } from "vitest";
import { changedLines, compactJson, jsonProblem, jsonToSave, looksLikeJson, prettyJson } from "./json";

const escaped = String.fromCharCode(92) + "u00e9";

describe("json values", () => {
  const original = `{"amount":1.50,"name":"caf${escaped}","list":[1, 2]}`;

  it("formats and compacts by whitespace only", () => {
    const pretty = prettyJson(original);
    expect(pretty).toContain('\n  "amount": 1.50');
    expect(pretty).toContain(`"caf${escaped}"`);
    expect(compactJson(pretty)).toBe(`{"amount":1.50,"name":"caf${escaped}","list":[1,2]}`);
  });

  it("saves the original when only whitespace changed, and keeps a one-line value on one line", () => {
    expect(jsonToSave(prettyJson(original), original)).toBe(original);
    const edited = prettyJson(original).replace("1.50", "2.00");
    expect(jsonToSave(edited, original)).toBe(`{"amount":2.00,"name":"caf${escaped}","list":[1,2]}`);
    expect(jsonToSave(edited, prettyJson(original))).toBe(edited);
  });

  it("tells where the JSON is broken", () => {
    expect(jsonProblem(original)).toBeNull();
    expect(jsonProblem('{\n  "a": 1\n  "b": 2\n}')).toMatchObject({ line: 3, column: 3, code: "CommaExpected" });
    expect(looksLikeJson("{not json")).toBe(false);
    expect(looksLikeJson("plain text")).toBe(false);
    expect(looksLikeJson(" [1,2]")).toBe(true);
  });

  it("finds the changed lines", () => {
    const r = changedLines(["{", "a", "b", "}"], ["{", "a", "c", "d", "}"]);
    expect([...r.a]).toEqual([2]);
    expect([...r.b]).toEqual([2, 3]);
  });
});
