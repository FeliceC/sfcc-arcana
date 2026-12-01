import { describe, it, expect } from "vitest";
import { instanceTypeOf, isMaskedPassword, ORGANIZATION_ID_RE, SfccClient } from "../src/sfcc/client";

type Call = { url: string; init?: RequestInit };
function fakeFetch(log: Call[]) {
  return (async (url: string | URL, init?: RequestInit) => {
    log.push({ url: String(url), init });
    if (String(url).includes("access_token")) return new Response(JSON.stringify({ access_token: "t", expires_in: 1800 }));
    if (init?.method === "PATCH") return new Response("{}");
    return new Response(JSON.stringify({ site: { id: "RefArch" }, c_enableFoo: true, c_label: "x", c_apiKey: "************" }));
  }) as typeof fetch;
}
const cfg = { shortCode: "kv7kzm78", organizationId: "f_ecom_zzte_053", clientId: "id", clientSecret: "sec" };

describe("SfccClient (SCAPI Preferences)", () => {
  it("asks a token for one instance with the read scope, then reads a group with masked passwords", async () => {
    const log: Call[] = [];
    const c = new SfccClient({ ...cfg, write: false, fetchImpl: fakeFetch(log) });
    const v = await c.getPreferences("RefArch", "General", "development");
    expect(v).toEqual({ enableFoo: true, label: "x", apiKey: "************" });
    expect(isMaskedPassword(v.apiKey)).toBe(true);
    const token = new URLSearchParams(String(log[0]!.init!.body));
    expect(token.get("grant_type")).toBe("client_credentials");
    expect(token.get("scope")).toBe("SALESFORCE_COMMERCE_API:zzte_053 sfcc.preferences");
    expect((log[0]!.init!.headers as Record<string, string>).Authorization).toBe(`Basic ${Buffer.from("id:sec").toString("base64")}`);
    expect(log[1]!.url).toBe("https://kv7kzm78.api.commercecloud.salesforce.com/configuration/preferences/v1/organizations/f_ecom_zzte_053/site-preference-groups/General/development?siteId=RefArch&maskPasswords=true");
    expect(log.every((call) => call.init?.signal instanceof AbortSignal)).toBe(true);
  });

  it("writes with the read-write scope and c_ prefixes", async () => {
    const log: Call[] = [];
    const c = new SfccClient({ ...cfg, write: true, fetchImpl: fakeFetch(log) });
    await c.patchPreferences("RefArch", "General", "staging", { enableFoo: false });
    expect(new URLSearchParams(String(log[0]!.init!.body)).get("scope")).toBe("SALESFORCE_COMMERCE_API:zzte_053 sfcc.preferences.rw");
    expect(log[1]!.init!.method).toBe("PATCH");
    expect(log[1]!.url).toContain("/site-preference-groups/General/staging?siteId=RefArch");
    expect(JSON.parse(String(log[1]!.init!.body))).toEqual({ c_enableFoo: false });
  });

  it("caches the token", async () => {
    const log: Call[] = [];
    const c = new SfccClient({ ...cfg, write: false, fetchImpl: fakeFetch(log) });
    await c.getPreferences("S", "G", "staging");
    await c.getPreferences("S", "G", "staging");
    expect(log.filter((l) => l.url.includes("access_token"))).toHaveLength(1);
  });

  it("knows organization IDs and their instance type", () => {
    for (const ok of ["f_ecom_zzte_053", "f_ecom_abcd_prd", "f_ecom_abcd_stg", "f_ecom_abcd_dev", "f_ecom_abcd_s01"]) expect(ORGANIZATION_ID_RE.test(ok)).toBe(true);
    for (const bad of ["zzte_053", "f_ecom_ZZTE_053", "f_ecom_zzte_05", "https://x"]) expect(ORGANIZATION_ID_RE.test(bad)).toBe(false);
    expect([instanceTypeOf("f_ecom_a_prd"), instanceTypeOf("f_ecom_a_stg"), instanceTypeOf("f_ecom_a_dev"), instanceTypeOf("f_ecom_a_053")]).toEqual(["production", "staging", "development", "sandbox"]);
  });
});
