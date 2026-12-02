import { describe, it, expect } from "vitest";
import { eq } from "drizzle-orm";
import { makeApp } from "./helpers";
import { AuditService } from "../src/audit/audit.service";
import { ChangesetRecordService } from "../src/changesets/changeset-record.service";
import { preferenceDefinitions, sites } from "../src/db/schema";

describe("changeset record", () => {
  it("lets the author describe a changeset and reads back its milestones with review comments, never values", async () => {
    const app = await makeApp();
    await app.demo.seed();
    const admin = await app.auth.setup("root@example.com", "Root", "root password long");
    const record = new ChangesetRecordService(app.db, app.changesets, new AuditService(app.db));
    const [site] = await app.db.select().from(sites).where(eq(sites.sfccSiteId, "RefArch"));
    const [threshold] = await app.db.select().from(preferenceDefinitions).where(eq(preferenceDefinitions.attributeId, "freeShippingThreshold"));
    const changeset = await app.changesets.create(admin.id, "Changes by Root");
    await app.changesets.setItem(admin.id, changeset.id, { siteId: site!.id, definitionId: threshold!.id, instanceType: "staging", value: 49 });

    expect(await record.setDetails(admin.id, changeset.id, { title: "Black Friday", description: "Free shipping from 49" })).toMatchObject({ title: "Black Friday", description: "Free shipping from 49" });
    const other = await app.auth.createUser(admin.id, "ed@example.com", "Ed", "editor password 1");
    await expect(record.setDetails(other.id, changeset.id, { title: "x", description: null })).rejects.toThrow(/Only the author/);

    await app.changesets.submit(admin.id, changeset.id);
    await app.changesets.review(admin.id, changeset.id, "approved", "Looks right for Black Friday");
    const activity = await record.activity(changeset.id);
    expect(activity.map((entry) => entry.action)).toEqual(["changeset.created", "changeset.submitted", "changeset.approved"]);
    expect(activity[2]).toMatchObject({ actor: "Root", comment: "Looks right for Black Friday" });
    // Timestamps are left out: one taken at second 49 would contain the value.
    expect(JSON.stringify(activity.map((entry) => ({ ...entry, createdAt: undefined })))).not.toContain("49");
    await app.close();
  });
});
