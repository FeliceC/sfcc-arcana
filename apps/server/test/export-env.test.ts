import { describe, it, expect } from "vitest";
import { unzipSync, strFromU8 } from "fflate";
import { eq } from "drizzle-orm";
import { makeApp } from "./helpers";
import { buildPreferencesXml, escapeXml } from "../src/export/xml";
import { ExportService } from "../src/export/export.service";
import { EnvironmentsService } from "../src/environments/environments.service";
import { environments, grants, preferenceDefinitions, roles, secretBlobs, sites, userRoles } from "../src/db/schema";

describe("xml builder", () => {
  it("groups by instance type, escapes, and writes locales", () => {
    const xml = buildPreferencesXml([
      { attributeId: "b", instanceType: "production", locale: "", valueType: "string", value: `a<b & "c"` },
      { attributeId: "a", instanceType: "development", locale: "", valueType: "boolean", value: true },
      { attributeId: "html", instanceType: "development", locale: "it_IT", valueType: "html", value: "<p>Ciao</p>" },
    ]);
    expect(xml).toContain(`<development>`);
    expect(xml.indexOf("<development>")).toBeLessThan(xml.indexOf("<production>"));
    expect(xml).toContain(`<preference preference-id="a">true</preference>`);
    expect(xml).toContain(`a&lt;b &amp; &quot;c&quot;`);
    expect(xml).toContain(`xml:lang="it_IT">&lt;p&gt;Ciao&lt;/p&gt;`);
    expect(xml).not.toContain("<staging>");
  });
  it("drops characters XML cannot hold", () => {
    expect(escapeXml("ok\u0001")).toBe("ok");
  });
});

describe("export", () => {
  it("exports a zip per site and includes secrets only with reveal permission", async () => {
    const app = await makeApp();
    await app.demo.seed();
    const admin = await app.auth.setup("root@example.com", "Root", "root password long");
    const site = (await app.db.select().from(sites).where(eq(sites.sfccSiteId, "RefArch")))[0]!;
    const key = (await app.db.select().from(preferenceDefinitions).where(eq(preferenceDefinitions.attributeId, "paymentGatewayApiKey")))[0]!;
    const thr = (await app.db.select().from(preferenceDefinitions).where(eq(preferenceDefinitions.attributeId, "freeShippingThreshold")))[0]!;
    const cs = await app.changesets.create(admin.id, "seed");
    await app.changesets.setItem(admin.id, cs.id, { siteId: site.id, definitionId: thr.id, instanceType: "development", value: 49.9 });
    await app.changesets.setItem(admin.id, cs.id, { siteId: site.id, definitionId: key.id, instanceType: "development", value: "sk_SECRET" });
    await app.changesets.submit(admin.id, cs.id);
    await app.changesets.publish(admin.id, cs.id);

    const svc = new ExportService(app.db, app.keyring, app.perms, app.audit);
    const full = await svc.exportSites(admin.id, [site.id]);
    const files = unzipSync(new Uint8Array(full.data));
    const name = Object.keys(files)[0]!;
    expect(name).toMatch(/^arcana_preferences_\d{8}T\d{6}\/sites\/RefArch\/preferences\.xml$/);
    const xml = strFromU8(files[name]!);
    expect(xml).toContain(`preference-id="freeShippingThreshold">49.9<`);
    expect(xml).toContain("sk_SECRET");
    expect(full.omittedSecrets).toBe(0);

    const reader = await app.auth.createUser(admin.id, "r@example.com", "Reader", "reader password 1");
    const [role] = await app.db.insert(roles).values({ name: "reader" }).returning();
    await app.db.insert(grants).values({ roleId: role!.id, action: "read" });
    await app.db.insert(userRoles).values({ userId: reader.id, roleId: role!.id });
    const partial = await svc.exportSites(reader.id, [site.id]);
    const pxml = strFromU8(Object.values(unzipSync(new Uint8Array(partial.data)))[0]!);
    expect(pxml).not.toContain("sk_SECRET");
    expect(pxml).not.toContain("paymentGatewayApiKey");
    expect(partial.omittedSecrets).toBe(1);
  });
});

describe("environments", () => {
  it("stores the client secret encrypted, never lists it, and tests the connection", async () => {
    const app = await makeApp();
    const admin = await app.auth.setup("root@example.com", "Root", "root password long");
    const svc = new EnvironmentsService(app.db, app.keyring, app.audit);
    await expect(svc.create(admin.id, { name: "x", kind: "staging", host: "https://evil.example/x" })).rejects.toThrow(/hostname/);

    const { id } = await svc.create(admin.id, {
      name: "Staging", kind: "staging", host: "zzxx-002.dx.commercecloud.salesforce.com", clientId: "cid", clientSecret: "TOP-SECRET",
    });
    const { id: prod } = await svc.create(admin.id, { name: "Prod", kind: "production", host: "zzxx-003.dx.commercecloud.salesforce.com" });
    expect(JSON.stringify(await app.db.select().from(secretBlobs))).not.toContain("TOP-SECRET");
    const list = await svc.list();
    expect(JSON.stringify(list)).not.toContain("TOP-SECRET");
    expect(list.find((e) => e.id === id)?.hasSecret).toBe(true);
    expect(list.find((e) => e.id === prod)?.writable).toBe(false);

    const calls: string[] = [];
    svc.fetchImpl = (async (url: string | URL, init?: RequestInit) => {
      calls.push(String(url));
      if (String(url).includes("access_token")) {
        expect(String((init?.headers as Record<string, string>).Authorization)).toBe(`Basic ${Buffer.from("cid:TOP-SECRET").toString("base64")}`);
        return new Response(JSON.stringify({ access_token: "t", expires_in: 60 }));
      }
      return new Response(JSON.stringify({ total: 2 }));
    }) as typeof fetch;
    expect(await svc.test(admin.id, id)).toEqual({ ok: true, message: "Connected. 2 site(s) visible." });
    expect(calls[1]).toBe("https://zzxx-002.dx.commercecloud.salesforce.com/s/-/dw/data/v24_5/sites?count=1");

    svc.fetchImpl = (async () => new Response("{}", { status: 401 })) as typeof fetch;
    expect((await svc.test(admin.id, id)).ok).toBe(false);
    const [row] = await app.db.select().from(environments).where(eq(environments.id, id));
    expect(row?.lastTestOk).toBe(false);

    expect((await svc.test(admin.id, prod)).message).toMatch(/required/);
  });
});
