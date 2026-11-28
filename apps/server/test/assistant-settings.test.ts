import { describe, it, expect } from "vitest";
import { makeApp } from "./helpers";
import { AssistantSettingsService } from "../src/assistant/assistant-settings.service";
import { settings } from "../src/db/schema";

describe("assistant settings", () => {
  it("keep the API key encrypted, never show it, and are off until a key is set", async () => {
    const app = await makeApp();
    const admin = await app.auth.setup("root@example.com", "Root", "root password long");
    const svc = new AssistantSettingsService(app.db, app.keyring, app.audit);
    expect(await svc.runtime()).toBeNull();
    await expect(svc.save(admin.id, { enabled: true, effort: "medium", maxLevel: "propose" })).rejects.toThrow(/API key/);

    const view = await svc.save(admin.id, { enabled: true, effort: "high", maxLevel: "read", apiKey: "sk-ant-test-123" });
    expect(view).toMatchObject({ enabled: true, effort: "high", maxLevel: "read", hasApiKey: true, model: "claude-opus-5-5" });
    expect(JSON.stringify(view)).not.toContain("sk-ant-test-123");
    expect(JSON.stringify(await app.db.select().from(settings))).not.toContain("sk-ant-test-123");
    expect(await svc.runtime()).toEqual({ apiKey: "sk-ant-test-123", effort: "high", maxLevel: "read" });

    // Saving without a new key keeps it; turning it off stops it.
    await svc.save(admin.id, { enabled: false, effort: "high", maxLevel: "read" });
    expect(await svc.runtime()).toBeNull();
    expect((await svc.view()).hasApiKey).toBe(true);
    await app.close();
  });
});
