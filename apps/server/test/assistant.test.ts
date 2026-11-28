import { describe, it, expect } from "vitest";
import { makeApp } from "./helpers";
import { ImportService } from "../src/import/import.service";
import { DriftService } from "../src/drift/drift.service";
import { EnvironmentsService } from "../src/environments/environments.service";
import { LiveService } from "../src/live/live.service";
import { ArcanaTools } from "../src/mcp/tools";
import { AssistantSettingsService } from "../src/assistant/assistant-settings.service";
import { AssistantService, QUESTIONS_PER_HOUR } from "../src/assistant/assistant.service";
import { exportZip } from "./sfcc-fixtures";
import { grants, roles, userRoles } from "../src/db/schema";

type Params = { model: string; fallbacks: unknown; betas: string[]; tools: { name: string }[]; messages: { role: string; content: unknown }[]; output_config: unknown };
const toolUse = (id: string, name: string, input: unknown) => ({ stop_reason: "tool_use", content: [{ type: "tool_use", id, name, input }] });
const say = (text: string) => ({ stop_reason: "end_turn", content: [{ type: "text", text }] });

describe("built-in assistant", () => {
  it("runs the tool loop as the person, masks secrets, drafts a changeset, and keeps the conversation", async () => {
    const app = await makeApp();
    const admin = await app.auth.setup("root@example.com", "Root", "root password long");
    await new ImportService(app.db, app.keyring, app.perms, app.audit, app.changesets).run(admin.id, exportZip(), { dryRun: false, baseline: true, secrets: ["Acme_API_Key"] });
    const drift = new DriftService(app.db, app.keyring, new EnvironmentsService(app.db, app.keyring, app.audit), app.perms, app.audit, app.changesets);
    const tools = new ArcanaTools(app.db, app.perms, app.values, app.changesets, drift, new LiveService(app.auth, app.perms), app.audit);
    const settings = new AssistantSettingsService(app.db, app.keyring, app.audit);
    const assistant = new AssistantService(settings, tools, app.audit, app.perms);
    const me = { id: admin.id, email: "root@example.com", displayName: "Root" };

    await expect(assistant.chat(me, { message: "hi" })).rejects.toThrow(/off/);
    await settings.save(admin.id, { enabled: true, effort: "medium", maxLevel: "propose", apiKey: "sk-ant-test" });

    const calls: Params[] = [];
    let script: unknown[] = [];
    let usedKey = "";
    assistant.createClient = ((apiKey: string) => {
      usedKey = apiKey;
      return { beta: { messages: { create: async (p: Params) => { calls.push(structuredClone(p)); return script.shift(); } } } };
    }) as never;

    script = [
      toolUse("t1", "get_values", { site: "Acme", instanceType: "staging" }),
      toolUse("t2", "get_values", { site: 42 }),
      toolUse("t3", "create_changeset", { title: "Raise maxItems on staging" }),
      say("Draft ready: maxItems 50 → 60 on staging. Shall I fill it in?"),
    ];
    const first = await assistant.chat(me, { message: "Raise maxItems to 60 on staging" });
    expect(usedKey).toBe("sk-ant-test");
    expect(calls[0]).toMatchObject({ model: "claude-opus-5-5", fallbacks: "default", betas: ["server-side-fallback-2026-07-01"], output_config: { effort: "medium" } });
    expect(calls[0]!.tools.map((t) => t.name)).toContain("submit_changeset");
    const results = JSON.stringify(calls.at(-1)!.messages);
    expect(results).toContain("(secret)");
    expect(results).not.toContain("k-123");
    expect(results).toContain("Invalid input");
    expect(first.tools).toEqual([{ name: "get_values", ok: true }, { name: "get_values", ok: false }, { name: "create_changeset", ok: true }]);
    expect(first.changesetIds).toHaveLength(1);
    expect((await app.changesets.get(first.changesetIds[0]!)).proposedVia).toBe("assistant");
    expect(first.reply).toMatch(/Draft ready/);

    // The next question carries the whole conversation, thinking and tool turns included.
    script = [say("Ok.")];
    await assistant.chat(me, { conversationId: first.conversationId, message: "Not now" });
    expect(calls.at(-1)!.messages.length).toBe(9);

    // Someone else can't continue it; a read-only setting hides the proposing tools.
    const other = await app.auth.createUser(admin.id, "o@example.com", "O", "other password 1");
    const [readers] = await app.db.insert(roles).values({ name: "readers" }).returning();
    await app.db.insert(grants).values({ roleId: readers!.id, action: "read" });
    await app.db.insert(userRoles).values({ userId: other.id, roleId: readers!.id });
    await expect(assistant.chat({ id: other.id, email: "o@example.com", displayName: "O" }, { conversationId: first.conversationId, message: "x" })).rejects.toThrow(/not found/);
    await settings.save(admin.id, { enabled: true, effort: "low", maxLevel: "read" });
    script = [say("Ok.")];
    await assistant.chat(me, { message: "What can you do?" });
    expect(calls.at(-1)!.tools.map((t) => t.name)).not.toContain("create_changeset");

    // Someone without a role can't use the organization's key.
    const noRole = await app.auth.createUser(admin.id, "n@example.com", "N", "norole password 1");
    await expect(assistant.chat({ id: noRole.id, email: "n@example.com", displayName: "N" }, { message: "hi" })).rejects.toThrow(/role/);

    // At most QUESTIONS_PER_HOUR questions per person per hour (3 asked above).
    for (let i = 0; i < QUESTIONS_PER_HOUR - 3; i++) { script = [say("Ok.")]; await assistant.chat(me, { message: "again" }); }
    await expect(assistant.chat(me, { message: "one more" })).rejects.toThrow(/last hour/);
    await app.close();
  });
});
