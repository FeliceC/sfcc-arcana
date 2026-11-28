import { BadRequestException, Inject, Injectable } from "@nestjs/common";
import { eq } from "drizzle-orm";
import { DB } from "../db/tokens";
import type { Database } from "../db/types";
import { settings } from "../db/schema";
import { KEYRING } from "../crypto/tokens";
import type { Keyring } from "../crypto/secrets";
import { readStoredSecret, replaceStoredSecret } from "../crypto/stored-secret";
import { AuditService } from "../audit/audit.service";
import type { TokenLevel } from "../tokens/api-tokens.service";

export const ASSISTANT_MODEL = "claude-opus-5-5";
export const ASSISTANT_EFFORTS = ["low", "medium", "high"] as const;
export type AssistantEffort = (typeof ASSISTANT_EFFORTS)[number];

/** What an admin sets. The Anthropic API key is write-only: sent to replace the stored one, never read back. */
export interface AssistantSettingsInput { enabled: boolean; effort: AssistantEffort; maxLevel: TokenLevel; apiKey?: string }
interface StoredAssistantSettings { enabled: boolean; effort: AssistantEffort; maxLevel: TokenLevel; apiKeyId: string | null }

const KEY = "assistant";
const API_KEY_AAD = "assistant:anthropic_api_key";
const DEFAULTS: StoredAssistantSettings = { enabled: false, effort: "medium", maxLevel: "propose", apiKeyId: null };

@Injectable()
export class AssistantSettingsService {
  constructor(@Inject(DB) private readonly db: Database, @Inject(KEYRING) private readonly keyring: Keyring, private readonly audit: AuditService) {}

  private async stored(): Promise<StoredAssistantSettings> {
    const [row] = await this.db.select().from(settings).where(eq(settings.key, KEY));
    return { ...DEFAULTS, ...(row?.value as Partial<StoredAssistantSettings> | undefined) };
  }

  /** Never includes the key, only whether one is stored. */
  async view() {
    const { apiKeyId, ...rest } = await this.stored();
    return { ...rest, model: ASSISTANT_MODEL, hasApiKey: !!apiKeyId };
  }

  async save(actorId: string, input: AssistantSettingsInput) {
    const previous = await this.stored();
    if (input.enabled && !input.apiKey && !previous.apiKeyId) throw new BadRequestException("Add an Anthropic API key to turn the assistant on");
    await this.db.transaction(async (tx) => {
      const apiKeyId = input.apiKey ? await replaceStoredSecret(tx as unknown as Database, this.keyring, API_KEY_AAD, input.apiKey.trim(), previous.apiKeyId) : previous.apiKeyId;
      const value: StoredAssistantSettings = { enabled: input.enabled, effort: input.effort, maxLevel: input.maxLevel, apiKeyId };
      await tx.insert(settings).values({ key: KEY, value, updatedBy: actorId })
        .onConflictDoUpdate({ target: settings.key, set: { value, updatedBy: actorId, updatedAt: new Date() } });
    });
    await this.audit.record({ actorId, action: "assistant.settings_changed", details: { enabled: input.enabled, effort: input.effort, maxLevel: input.maxLevel, keyChanged: !!input.apiKey } });
    return this.view();
  }

  /** For the server only: the key and settings to run a conversation, or null when the assistant is off. */
  async runtime(): Promise<{ apiKey: string; effort: AssistantEffort; maxLevel: TokenLevel } | null> {
    const s = await this.stored();
    if (!s.enabled) return null;
    const apiKey = await readStoredSecret(this.db, this.keyring, API_KEY_AAD, s.apiKeyId);
    return apiKey ? { apiKey, effort: s.effort, maxLevel: s.maxLevel } : null;
  }
}
