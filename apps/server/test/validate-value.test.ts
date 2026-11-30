import { describe, it, expect } from "vitest";
import { strToU8, zipSync } from "fflate";
import { BadRequestException } from "@nestjs/common";
import { eq } from "drizzle-orm";
import { makeApp } from "./helpers";
import { exportZip } from "./sfcc-fixtures";
import { changesetItems, preferenceDefinitions, sites } from "../src/db/schema";
import { valueProblem, type ValueTarget } from "../src/values/validate-value";
import { coerce } from "../src/import/parse";
import { ImportService } from "../src/import/import.service";
import { DriftService } from "../src/drift/drift.service";
import { EnvironmentsService } from "../src/environments/environments.service";
import { LiveService } from "../src/live/live.service";
import { ArcanaTools, type ToolCaller } from "../src/mcp/tools";

const target = (valueType: string, extra: Partial<ValueTarget> = {}): ValueTarget =>
  ({ attributeId: "pref", valueType, enumValues: null, isSecret: false, ...extra });
const fits = (valueType: string, value: unknown, extra: Partial<ValueTarget> = {}) => valueProblem(target(valueType, extra), value) === null;

describe("value types", () => {
  it("names the preference and the expected type, never the value", () => {
    expect(valueProblem(target("int", { attributeId: "abandonedCartInactivityTime" }), "abc")).toBe("abandonedCartInactivityTime expects an integer");
    expect(valueProblem(target("boolean"), "yes")).toBe("pref expects true or false");
    expect(valueProblem(target("enum_of_string", { enumValues: ["a", "b"] }), "secret-ish")).toBe("pref expects one of a, b");
  });

  it("checks text, numbers and booleans", () => {
    for (let valueType of ["string", "text", "html", "email", "image", "password", "date", "datetime"]) {
      expect(fits(valueType, "x")).toBe(true);
      expect(fits(valueType, 5)).toBe(false);
    }
    expect(fits("int", 5)).toBe(true);
    expect(fits("int", 5.5)).toBe(false);
    expect(fits("int", "5")).toBe(false);
    expect(fits("double", 5.5)).toBe(true);
    expect(fits("quantity", "5")).toBe(false);
    expect(fits("double", Number.NaN)).toBe(false);
    expect(fits("money", 9.99)).toBe(true);
    expect(fits("money", "9.99")).toBe(true);
    expect(fits("money", "nine")).toBe(false);
    expect(fits("boolean", false)).toBe(true);
    expect(fits("boolean", "true")).toBe(false);
  });

  it("accepts null for every type: it clears the value", () => {
    for (let valueType of ["string", "int", "double", "boolean", "enum_of_string", "set_of_int", "password"]) expect(fits(valueType, null)).toBe(true);
    expect(fits("string", null, { isSecret: true })).toBe(true);
  });

  it("keeps enums within their values", () => {
    const enumValues = ["single-page", "multi-step"];
    expect(fits("enum_of_string", "multi-step", { enumValues })).toBe(true);
    expect(fits("enum_of_string", "", { enumValues })).toBe(true);
    expect(fits("enum_of_string", "one-click", { enumValues })).toBe(false);
    expect(fits("enum_of_string", "anything")).toBe(true);
    expect(fits("enum_of_int", 2, { enumValues: ["1", "2"] })).toBe(true);
    expect(fits("enum_of_int", 3, { enumValues: ["1", "2"] })).toBe(false);
    expect(fits("enum_of_int", "2", { enumValues: ["1", "2"] })).toBe(false);
    expect(fits("enum_of_string_multi", ["a", "b"], { enumValues: ["a", "b"] })).toBe(true);
    expect(fits("enum_of_string_multi", "a", { enumValues: ["a", "b"] })).toBe(true);
    expect(fits("enum_of_string_multi", ["a", "c"], { enumValues: ["a", "b"] })).toBe(false);
    const many = Array.from({ length: 12 }, (_, i) => `v${i}`);
    expect(valueProblem(target("enum_of_string", { enumValues: many }), "x")).toBe("pref expects one of v0, v1, v2, v3, v4, v5, v6, v7, v8, v9, …");
  });

  it("checks set types item by item, numbers as numbers or as the text the import keeps", () => {
    expect(fits("set_of_string", ["IT", "DE"])).toBe(true);
    expect(fits("set_of_string", "IT")).toBe(false);
    expect(fits("set_of_string", ["IT", 1])).toBe(false);
    expect(fits("set_of_int", [1, 2])).toBe(true);
    expect(fits("set_of_int", ["1", "2"])).toBe(true);
    expect(fits("set_of_int", [1, 2.5])).toBe(false);
    expect(fits("set_of_int", ["1", "x"])).toBe(false);
    expect(fits("set_of_double", [1.5, "2.5"])).toBe(true);
    expect(fits("set_of_double", [null])).toBe(false);
  });

  it("accepts any value for a type it doesn't know, and only text for a secret", () => {
    expect(fits("some_future_type", { any: "thing" })).toBe(true);
    expect(fits("string", 5, { isSecret: true })).toBe(false);
  });

  it("accepts every value the import produces from valid XML text", () => {
    const samples: [string, string | string[], string[] | null][] = [
      ["string", "x", null], ["text", "a\nb", null], ["html", "<p>x</p>", null], ["email", "a@b.c", null], ["password", "k", null],
      ["image", "a.png", null], ["date", "2026-06-14Z", null], ["datetime", "2026-06-14T10:00:00.000Z", null],
      ["boolean", "true", null], ["int", "-3", null], ["double", "1.5", null], ["quantity", "2", null], ["money", "9.99", null],
      ["enum_of_string", "a", ["a", "b"]], ["enum_of_string", "", ["a", "b"]], ["enum_of_int", "2", ["1", "2"]],
      ["set_of_string", ["IT", "DE"], null], ["set_of_int", ["1", "2"], null], ["set_of_double", "1.5\n2", null],
      ["enum_of_string_multi", ["a", "b"], ["a", "b"]],
    ];
    for (let [valueType, raw, enumValues] of samples) {
      const coerced = coerce(raw, valueType, enumValues);
      if ("error" in coerced) throw new Error(`${valueType}: ${coerced.error}`);
      expect(valueProblem(target(valueType, { enumValues }), coerced.value), valueType).toBeNull();
    }
  });
});

describe("values entering a changeset", () => {
  async function seeded() {
    const app = await makeApp();
    await app.demo.seed();
    const admin = (await app.auth.setup("root@example.com", "Root", "root password long")).id;
    const [site] = await app.db.select().from(sites).where(eq(sites.sfccSiteId, "RefArch"));
    const definitions = new Map((await app.db.select().from(preferenceDefinitions)).map((d) => [d.attributeId, d.id]));
    const item = (attributeId: string, value: unknown) =>
      ({ siteId: site!.id, definitionId: definitions.get(attributeId)!, instanceType: "production" as const, value });
    return { app, admin, item };
  }

  it("refuses a wrong value in setItem with a 400 naming the preference", async () => {
    const { app, admin, item } = await seeded();
    const changeset = await app.changesets.create(admin, "Wrong types");
    const refused = app.changesets.setItem(admin, changeset.id, item("searchResultsPerPage", "abc"));
    await expect(refused).rejects.toBeInstanceOf(BadRequestException);
    await expect(refused).rejects.toThrow("searchResultsPerPage expects an integer");
    await expect(app.changesets.setItem(admin, changeset.id, item("checkoutMode", "one-click"))).rejects.toThrow("checkoutMode expects one of single-page, multi-step");
    await app.changesets.setItem(admin, changeset.id, item("searchResultsPerPage", null));
    await app.changesets.setItem(admin, changeset.id, item("enabledCountries", ["IT", "DE"]));
    expect(await app.changesets.items(changeset.id)).toHaveLength(2);
    await app.close();
  });

  it("refuses the whole batch in setItems when one value is wrong, listing the bad ones", async () => {
    const { app, admin, item } = await seeded();
    const changeset = await app.changesets.create(admin, "Batch");
    const batch = [item("searchResultsPerPage", 24), item("enableApplePay", "yes"), item("freeShippingThreshold", "free")];
    const refused = app.changesets.setItems(admin, changeset.id, batch);
    await expect(refused).rejects.toBeInstanceOf(BadRequestException);
    await expect(refused).rejects.toThrow("Invalid values, nothing was saved: enableApplePay expects true or false; freeShippingThreshold expects a number");
    expect(await app.db.select().from(changesetItems).where(eq(changesetItems.changesetId, changeset.id))).toEqual([]);
    await app.close();
  });

  it("refuses a suggestion whose value doesn't fit", async () => {
    const { app, admin, item } = await seeded();
    const changeset = await app.changesets.create(admin, "Review");
    const threshold = item("freeShippingThreshold", 50);
    await app.changesets.setItem(admin, changeset.id, threshold);
    expect((await app.changesets.submit(admin, changeset.id)).status).toBe("in_review");
    const suggestion = { siteId: threshold.siteId, definitionId: threshold.definitionId, instanceType: threshold.instanceType, comment: "lower", hasValue: true };
    await expect(app.suggestions.suggest(admin, changeset.id, { ...suggestion, value: "forty" })).rejects.toThrow("freeShippingThreshold expects a number");
    expect((await app.suggestions.suggest(admin, changeset.id, { ...suggestion, value: 40 })).valuePlain).toBe(40);
    await app.close();
  });

  it("lists an imported value outside its enum as invalid instead of refusing the import", async () => {
    const app = await makeApp();
    const admin = await app.auth.setup("root@example.com", "Root", "root password long");
    const values = `<value-definitions><value-definition><value>1</value></value-definition><value-definition><value>2</value></value-definition></value-definitions>`;
    const meta = `<metadata><type-extension type-id="SitePreferences"><custom-attribute-definitions>
      <attribute-definition attribute-id="pageSize"><type>enum-of-int</type>${values}</attribute-definition>
      <attribute-definition attribute-id="title"><type>string</type></attribute-definition>
      </custom-attribute-definitions></type-extension></metadata>`;
    const preferences = `<preferences><custom-preferences><staging>
      <preference preference-id="pageSize">3</preference><preference preference-id="title">Shop</preference>
      </staging></custom-preferences></preferences>`;
    const zip = zipSync({ "x/meta/m.xml": strToU8(meta), "x/sites/Acme/preferences.xml": strToU8(preferences) });
    const report = await new ImportService(app.db, app.keyring, app.perms, app.audit, app.changesets).run(admin.id, zip, { dryRun: false, baseline: true });
    expect(report.invalid).toEqual([{ site: "Acme", attributeId: "pageSize", instanceType: "staging", error: "pageSize expects one of 1, 2" }]);
    expect(report.baselined).toBe(1);
    await app.close();
  });

  it("refuses a wrong value proposed by an assistant through set_values", async () => {
    const app = await makeApp();
    const admin = await app.auth.setup("root@example.com", "Root", "root password long");
    await new ImportService(app.db, app.keyring, app.perms, app.audit, app.changesets).run(admin.id, exportZip(), { dryRun: false, baseline: true });
    const drift = new DriftService(app.db, app.keyring, new EnvironmentsService(app.db, app.keyring, app.audit), app.perms, app.audit, app.changesets);
    const tools = new ArcanaTools(app.db, app.perms, app.values, app.changesets, drift, new LiveService(app.auth, app.perms), app.audit);
    const me: ToolCaller = { user: { id: admin.id, email: "root@example.com", displayName: "Root" }, level: "propose", via: "test" };
    const draft = await tools.propose.create_changeset.run(me, { title: "Raise maxItems" });
    const values = [{ site: "Acme", attributeId: "enableChat", instanceType: "staging" as const, value: false }, { site: "Acme", attributeId: "maxItems", instanceType: "staging" as const, value: "sixty" }];
    await expect(tools.propose.set_values.run(me, { changesetId: draft.id, values })).rejects.toThrow("maxItems expects an integer");
    expect(await app.changesets.items(draft.id)).toEqual([]);
    await app.close();
  });
});
