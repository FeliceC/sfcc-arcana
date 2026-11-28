import { describe, it, expect } from "vitest";
import { makeApp } from "./helpers";
import { ImportService } from "../src/import/import.service";
import { DriftService } from "../src/drift/drift.service";
import { EnvironmentsService } from "../src/environments/environments.service";
import { ArcanaTools, type ToolCaller } from "../src/mcp/tools";
import { exportZip } from "./sfcc-fixtures";
import { LiveService } from "../src/live/live.service";

describe("assistant tools", () => {
  it("read as the caller, never show secrets, and hide sites the caller can't see", async () => {
    const app = await makeApp();
    const admin = await app.auth.setup("root@example.com", "Root", "root password long");
    await new ImportService(app.db, app.keyring, app.perms, app.audit, app.changesets).run(admin.id, exportZip(), { dryRun: false, baseline: true, secrets: ["Acme_API_Key"] });
    const drift = new DriftService(app.db, app.keyring, new EnvironmentsService(app.db, app.keyring, app.audit), app.perms, app.audit, app.changesets);
    const tools = new ArcanaTools(app.db, app.perms, app.values, app.changesets, drift, new LiveService(app.auth, app.perms), app.audit);
    const me: ToolCaller = { user: { id: admin.id, email: "root@example.com", displayName: "Root" }, level: "read", via: "test" };

    expect(await tools.read.list_sites.run(me)).toEqual([{ siteId: "Acme", name: "Acme" }]);
    expect((await tools.read.search_preferences.run(me, { query: "api" })).map((d) => d.attributeId)).toEqual(["Acme_API_Key"]);
    // Every word must match, in the id, group, display name or description from the metadata.
    expect(await tools.read.search_preferences.run(me, { query: "basket items" })).toMatchObject([{ attributeId: "maxItems", displayName: "Basket size", description: "Most items a basket may hold" }]);
    expect(await tools.read.search_preferences.run(me, { query: "basket chat" })).toEqual([]);
    expect((await tools.read.search_preferences.run(me, {})).length).toBe(5);
    const values = await tools.read.get_values.run(me, { site: "Acme", instanceType: "staging" });
    expect(values.find((v) => v.attributeId === "maxItems")?.value).toBe(50);
    expect(values.find((v) => v.attributeId === "Acme_API_Key")?.value).toBe("(secret)");
    expect(JSON.stringify(values)).not.toContain("k-123");
    expect((await tools.read.value_history.run(me, { site: "Acme", attributeId: "maxItems", instanceType: "staging" }))[0]).toMatchObject({ version: 1, value: 50 });

    const stranger = await app.auth.createUser(admin.id, "s@example.com", "S", "stranger password 1");
    const them: ToolCaller = { user: { id: stranger.id, email: "s@example.com", displayName: "S" }, level: "read", via: "test" };
    expect(await tools.read.list_sites.run(them)).toEqual([]);
    await expect(tools.read.get_values.run(them, { site: "Acme" })).rejects.toThrow(/No site Acme you can see/);

    // Proposing: a draft marked as coming from an assistant, filled within edit rights, never with secrets, then submitted.
    const draft = await tools.propose.create_changeset.run({ ...me, level: "propose", via: "mcp:Claude Code" }, { title: "Raise maxItems on staging" });
    expect((await app.changesets.get(draft.id)).proposedVia).toBe("mcp:Claude Code");
    await expect(tools.propose.set_values.run(me, { changesetId: draft.id, values: [{ site: "Acme", attributeId: "Acme_API_Key", instanceType: "staging", value: "x" }] })).rejects.toThrow(/secret/);
    expect(await tools.propose.set_values.run(me, { changesetId: draft.id, values: [{ site: "Acme", attributeId: "maxItems", instanceType: "staging", value: 60 }] })).toEqual({ changesetId: draft.id, values: 1 });
    await expect(tools.propose.set_values.run(them, { changesetId: draft.id, values: [{ site: "Acme", attributeId: "maxItems", instanceType: "staging", value: 1 }] })).rejects.toThrow();
    expect((await tools.propose.submit_changeset.run(me, { id: draft.id })).status).not.toBe("draft");
    await app.close();
  });
});
