import { describe, it, expect } from "vitest";
import { eq } from "drizzle-orm";
import { makeApp } from "./helpers";
import { changesetItems } from "../src/db/schema";

describe("jsonb values", () => {
  it("keeps strings that look like JSON as strings", async () => {
    const app = await makeApp();
    await app.demo.seed();
    const admin = await app.auth.setup("root@example.com", "Root", "root password long");
    const [site] = await app.db.query.sites.findMany();
    const def = (await app.db.query.preferenceDefinitions.findMany()).find((d) => d.valueType === "string" && !d.isSecret)!;
    const cs = await app.changesets.create(admin.id, "t");
    for (const value of ["5", "true", "null", '[{"ID":"a"}]', '{"b":1,"a":2}']) {
      await app.changesets.setItem(admin.id, cs.id, { siteId: site!.id, definitionId: def.id, instanceType: "development", value });
      const [row] = await app.db.select().from(changesetItems).where(eq(changesetItems.changesetId, cs.id));
      expect(row!.valuePlain).toBe(value);
    }
    await app.close();
  });
});
