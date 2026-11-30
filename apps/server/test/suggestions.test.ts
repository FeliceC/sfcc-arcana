import { describe, it, expect, beforeAll } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { makeApp } from "./helpers";
import { parseSuggestion } from "../src/changesets/suggestions.service";
import { BackupService } from "../src/backup/backup.service";
import { RESET_CONFIRMATION, SitesService } from "../src/sites/sites.service";
import { auditLog, changesetItems, changesetSuggestions, grants, preferenceDefinitions, roles, sites, userRoles } from "../src/db/schema";

let app: Awaited<ReturnType<typeof makeApp>>;
let admin: string, editor: string, approver: string, outsider: string;
let site: string, threshold: string, apiKey: string;

async function setUp() {
  app = await makeApp();
  await app.demo.seed();
  admin = (await app.auth.setup("admin@example.com", "Admin", "correct horse battery")).id;
  editor = (await app.auth.createUser(admin, "ed@example.com", "Editor", "editor password 1")).id;
  approver = (await app.auth.createUser(admin, "ap@example.com", "Approver", "approver password 1")).id;
  outsider = (await app.auth.createUser(admin, "out@example.com", "Outsider", "outsider password 1")).id;
  const [editorRole] = await app.db.insert(roles).values({ name: "editor" }).returning();
  const [approverRole] = await app.db.insert(roles).values({ name: "approver" }).returning();
  const [readerRole] = await app.db.insert(roles).values({ name: "reader" }).returning();
  await app.db.insert(grants).values([
    { roleId: editorRole!.id, action: "edit" },
    { roleId: approverRole!.id, action: "approve", instanceType: "production" },
    { roleId: readerRole!.id, action: "read" },
  ]);
  await app.db.insert(userRoles).values([
    { userId: editor, roleId: editorRole!.id }, { userId: approver, roleId: approverRole!.id }, { userId: outsider, roleId: readerRole!.id },
  ]);
  site = (await app.db.select().from(sites).where(eq(sites.sfccSiteId, "RefArch")))[0]!.id;
  threshold = (await app.db.select().from(preferenceDefinitions).where(eq(preferenceDefinitions.attributeId, "freeShippingThreshold")))[0]!.id;
  apiKey = (await app.db.select().from(preferenceDefinitions).where(eq(preferenceDefinitions.attributeId, "paymentGatewayApiKey")))[0]!.id;
}

/** A production changeset by the editor, in review, with the threshold and the API key. */
async function changesetInReview(): Promise<string> {
  const changeset = await app.changesets.create(editor, "Prod values");
  await app.changesets.setItem(editor, changeset.id, { siteId: site, definitionId: threshold, instanceType: "production", value: 50 });
  await app.changesets.setItem(editor, changeset.id, { siteId: site, definitionId: apiKey, instanceType: "production", value: "sk_live_SECRET" });
  expect((await app.changesets.submit(editor, changeset.id)).status).toBe("in_review");
  return changeset.id;
}

const onThreshold = (comment: string, extra: Record<string, unknown> = {}) =>
  parseSuggestion({ siteId: site, definitionId: threshold, instanceType: "production", comment, ...extra });

describe("suggestions", () => {
  beforeAll(setUp);

  it("tells a suggested value, even null, from a comment only", () => {
    expect(onThreshold("why?")).toMatchObject({ hasValue: false, value: null });
    expect(onThreshold("clear it", { value: null })).toMatchObject({ hasValue: true, value: null });
    expect(onThreshold("lower", { value: 40 })).toMatchObject({ hasValue: true, value: 40 });
    expect(() => onThreshold("   ")).toThrow();
    expect(() => onThreshold("x".repeat(2001))).toThrow();
  });

  it("a reviewer suggests, the author applies: the value changes, the changeset goes back to draft", async () => {
    const changesetId = await changesetInReview();
    const suggestion = await app.suggestions.suggest(approver, changesetId, onThreshold("40 is enough", { value: 40 }));
    expect(suggestion).toMatchObject({ status: "open", hasValue: true, valuePlain: 40, authorId: approver });

    await app.suggestions.apply(editor, suggestion.id);
    const item = (await app.changesets.items(changesetId)).find((candidate) => candidate.definitionId === threshold)!;
    expect(item.valuePlain).toBe(40);
    expect((await app.changesets.get(changesetId)).status).toBe("draft");
    const [listed] = await app.suggestions.list(changesetId);
    expect(listed).toMatchObject({ status: "applied", resolvedBy: editor, author: "Approver" });
    expect(listed!.resolvedAt).toBeInstanceOf(Date);

    const actions = (await app.db.select().from(auditLog).where(eq(auditLog.target, changesetId))).map((entry) => entry.action);
    expect(actions).toEqual(expect.arrayContaining(["changeset.suggested", "changeset.suggestion_applied"]));
  });

  it("the author dismisses, and a dismissed suggestion can't be applied", async () => {
    const changesetId = await changesetInReview();
    const suggestion = await app.suggestions.suggest(approver, changesetId, onThreshold("try 45", { value: 45 }));
    await app.suggestions.dismiss(editor, suggestion.id);
    expect((await app.suggestions.list(changesetId))[0]).toMatchObject({ status: "dismissed", resolvedBy: editor });
    await expect(app.suggestions.apply(editor, suggestion.id)).rejects.toThrow(/dismissed/);
    await expect(app.suggestions.dismiss(editor, suggestion.id)).rejects.toThrow(/dismissed/);
    expect((await app.changesets.get(changesetId)).status).toBe("in_review");
  });

  it("refuses a user who can neither approve the value nor wrote the changeset", async () => {
    const changesetId = await changesetInReview();
    await expect(app.suggestions.suggest(outsider, changesetId, onThreshold("hello"))).rejects.toThrow(/approve/);
    const own = await app.suggestions.suggest(editor, changesetId, onThreshold("note to self"));
    expect(own.hasValue).toBe(false);
    await expect(app.suggestions.apply(editor, own.id)).rejects.toThrow(/no value/);
    await expect(app.suggestions.dismiss(outsider, own.id)).rejects.toThrow(/Only the author/);
  });

  it("only the changeset's author applies", async () => {
    const changesetId = await changesetInReview();
    const suggestion = await app.suggestions.suggest(approver, changesetId, onThreshold("60", { value: 60 }));
    await expect(app.suggestions.apply(approver, suggestion.id)).rejects.toThrow(/Only the author/);
    await app.suggestions.dismiss(approver, suggestion.id);
  });

  it("takes comments on a secret but never a value, and hides nothing it doesn't have", async () => {
    const changesetId = await changesetInReview();
    const onKey = (extra: Record<string, unknown>) =>
      parseSuggestion({ siteId: site, definitionId: apiKey, instanceType: "production", comment: "rotate it?", ...extra });
    await expect(app.suggestions.suggest(approver, changesetId, onKey({ value: "sk_live_OTHER" }))).rejects.toThrow(/secret/);
    await app.suggestions.suggest(approver, changesetId, onKey({}));
    const [listed] = await app.suggestions.list(changesetId);
    expect(listed).toMatchObject({ secret: true, hasValue: false, valuePlain: null });
    expect(JSON.stringify(await app.db.select().from(changesetSuggestions))).not.toContain("sk_live");
  });

  it("refuses a value that isn't in the changeset, and a changeset that isn't in review", async () => {
    const changesetId = await changesetInReview();
    await expect(app.suggestions.suggest(approver, changesetId,
      parseSuggestion({ siteId: site, definitionId: threshold, instanceType: "staging", comment: "x", value: 1 }))).rejects.toThrow(/not in the changeset/);
    const draft = await app.changesets.create(editor, "Draft");
    await app.changesets.setItem(editor, draft.id, { siteId: site, definitionId: threshold, instanceType: "production", value: 5 });
    await expect(app.suggestions.suggest(approver, draft.id, onThreshold("x"))).rejects.toThrow(/in review/);
  });

  it("discarding the changeset deletes its suggestions", async () => {
    const changesetId = await changesetInReview();
    await app.suggestions.suggest(approver, changesetId, onThreshold("bye", { value: 1 }));
    await app.changesets.discard(editor, changesetId);
    expect(await app.db.select().from(changesetSuggestions).where(eq(changesetSuggestions.changesetId, changesetId))).toHaveLength(0);
  });
});

describe("suggestions when sites go away", () => {
  beforeAll(async () => {
    process.env.ARCANA_BACKUP_DIR = mkdtempSync(join(tmpdir(), "arcana-suggestions-"));
    await setUp();
  });

  it("deleting a site and resetting all data both go through", async () => {
    const sitesService = new SitesService(app.db, app.perms, app.audit, new BackupService(app.db, app.audit, app.keyring));
    const changesetId = await changesetInReview();
    await app.suggestions.suggest(approver, changesetId, onThreshold("site goes", { value: 1 }));
    await sitesService.delete(admin, site, "RefArch");
    expect(await app.db.select().from(changesetSuggestions)).toHaveLength(0);
    expect(await app.db.select().from(changesetItems).where(eq(changesetItems.changesetId, changesetId))).toHaveLength(0);

    const [other] = await app.db.select().from(sites);
    const changeset = await app.changesets.create(editor, "Other site");
    await app.changesets.setItem(editor, changeset.id, { siteId: other!.id, definitionId: threshold, instanceType: "production", value: 7 });
    await app.changesets.submit(editor, changeset.id);
    await app.suggestions.suggest(approver, changeset.id,
      parseSuggestion({ siteId: other!.id, definitionId: threshold, instanceType: "production", comment: "reset", value: 8 }));
    await sitesService.reset(admin, RESET_CONFIRMATION);
    expect(await app.db.select().from(changesetSuggestions)).toHaveLength(0);
  });
});
