import { describe, it, expect } from "vitest";
import { SfccClient } from "../src/sfcc/client";

function fakeFetch(log: { url: string; init?: RequestInit }[]) {
  return (async (url: string | URL, init?: RequestInit) => {
    log.push({ url: String(url), init });
    if (String(url).includes("access_token")) {
      return new Response(JSON.stringify({ access_token: "t", expires_in: 1800 }));
    }
    return new Response(JSON.stringify({ _v: "24.5", c_enableFoo: true, c_label: "x", id: "grp" }));
  }) as typeof fetch;
}

describe("SfccClient", () => {
  it("reads a preference group and strips c_ prefixes", async () => {
    const log: { url: string; init?: RequestInit }[] = [];
    const c = new SfccClient({ host: "h.example", clientId: "id", clientSecret: "sec", apiVersion: "v24_5", fetchImpl: fakeFetch(log) });
    const v = await c.getPreferences("RefArch", "General", "development");
    expect(v).toEqual({ enableFoo: true, label: "x" });
    expect(log[1]?.url).toBe("https://h.example/s/-/dw/data/v24_5/sites/RefArch/site_preferences/preference_groups/General/development");
  });
  it("caches the token", async () => {
    const log: { url: string }[] = [];
    const c = new SfccClient({ host: "h", clientId: "i", clientSecret: "s", apiVersion: "v24_5", fetchImpl: fakeFetch(log) });
    await c.getPreferences("S", "G", "staging");
    await c.getPreferences("S", "G", "staging");
    expect(log.filter((l) => l.url.includes("access_token"))).toHaveLength(1);
  });
});
