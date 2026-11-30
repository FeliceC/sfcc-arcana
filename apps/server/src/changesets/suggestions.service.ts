import {
  BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException,
} from "@nestjs/common";
import { and, asc, eq } from "drizzle-orm";
import { z } from "zod";
import { DB } from "../db/tokens";
import type { Database } from "../db/types";
import { changesetItems, changesetSuggestions, preferenceDefinitions, SuggestionStatus, users } from "../db/schema";
import { PermissionsService } from "../permissions/permissions.service";
import { AuditService } from "../audit/audit.service";
import { parse } from "../common/http";
import { ChangesetsService } from "./changesets.service";
import { valueProblem } from "../values/validate-value";

/** What identifies one value in a changeset, as sent by clients. */
export const ValueKeyBody = z.object({
  siteId: z.string().uuid(),
  definitionId: z.string().uuid(),
  instanceType: z.enum(["sandbox", "development", "staging", "production"]),
  locale: z.string().optional(),
});

const SuggestionBody = ValueKeyBody.extend({
  comment: z.string().trim().min(1).max(2000),
  value: z.unknown().optional(),
});

export type SuggestionInput = Omit<z.infer<typeof SuggestionBody>, "value"> & { value: unknown; hasValue: boolean };
type Suggestion = typeof changesetSuggestions.$inferSelect;

/** Reads a suggestion request. Sending the "value" key, even as null, is what makes it a suggested value. */
export function parseSuggestion(body: unknown): SuggestionInput {
  const input = parse(SuggestionBody, body);
  const hasValue = typeof body === "object" && body !== null && Object.hasOwn(body, "value");
  return { ...input, value: hasValue ? input.value : null, hasValue };
}

@Injectable()
export class SuggestionsService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly changesets: ChangesetsService,
    private readonly perms: PermissionsService,
    private readonly audit: AuditService,
  ) {}

  /** The suggestions of a changeset, oldest first, with their author's name. */
  async list(changesetId: string) {
    const rows = await this.db
      .select({ suggestion: changesetSuggestions, author: users.displayName, isSecret: preferenceDefinitions.isSecret })
      .from(changesetSuggestions)
      .innerJoin(users, eq(users.id, changesetSuggestions.authorId))
      .innerJoin(preferenceDefinitions, eq(preferenceDefinitions.id, changesetSuggestions.definitionId))
      .where(eq(changesetSuggestions.changesetId, changesetId))
      .orderBy(asc(changesetSuggestions.createdAt));
    return rows.map((row) => ({
      ...row.suggestion, author: row.author, secret: row.isSecret,
      valuePlain: row.isSecret ? null : row.suggestion.valuePlain,
    }));
  }

  /**
   * Leaves a comment, and optionally a value, on one value of a changeset in review. Allowed to whoever may approve
   * that value and to the changeset's author. Secret preferences take comments only.
   */
  async suggest(actorId: string, changesetId: string, input: SuggestionInput): Promise<Suggestion> {
    const changeset = await this.changesets.get(changesetId);
    if (changeset.status !== "in_review") throw new ConflictException("Suggestions are possible only while a changeset is in review");
    const [definition] = await this.db.select().from(preferenceDefinitions).where(eq(preferenceDefinitions.id, input.definitionId));
    if (!definition) throw new BadRequestException("Unknown preference");
    const locale = input.locale ?? "";
    const [item] = await this.db.select({ id: changesetItems.id }).from(changesetItems).where(and(
      eq(changesetItems.changesetId, changesetId), eq(changesetItems.siteId, input.siteId),
      eq(changesetItems.definitionId, definition.id), eq(changesetItems.instanceType, input.instanceType),
      eq(changesetItems.locale, locale),
    ));
    if (!item) throw new BadRequestException("This value is not in the changeset");
    const scope = { siteId: input.siteId, groupId: definition.groupId, instanceType: input.instanceType };
    if (changeset.authorId !== actorId && !(await this.perms.can(actorId, "approve", scope))) {
      throw new ForbiddenException("Only the author or someone who may approve this value can comment on it");
    }
    if (definition.isSecret && input.hasValue) throw new BadRequestException("A secret takes comments only, not a suggested value");
    const problem = input.hasValue ? valueProblem(definition, input.value) : null;
    if (problem) throw new BadRequestException(problem);
    const [suggestion] = await this.db.insert(changesetSuggestions).values({
      changesetId, siteId: input.siteId, definitionId: definition.id, instanceType: input.instanceType, locale,
      comment: input.comment, valuePlain: input.hasValue ? input.value : null, hasValue: input.hasValue, authorId: actorId,
    }).returning();
    await this.audit.record({
      actorId, action: "changeset.suggested", target: changesetId,
      details: { suggestionId: suggestion!.id, siteId: input.siteId, definitionId: definition.id, instanceType: input.instanceType, hasValue: input.hasValue },
    });
    return suggestion!;
  }

  /** Puts the suggested value in the changeset, as an edit by its author: back to draft, earlier approvals lapse. */
  async apply(actorId: string, suggestionId: string): Promise<void> {
    const suggestion = await this.find(suggestionId);
    const changeset = await this.changesets.get(suggestion.changesetId);
    if (changeset.authorId !== actorId) throw new ForbiddenException("Only the author of the changeset can apply a suggestion");
    if (!suggestion.hasValue) throw new BadRequestException("This suggestion has no value to apply");
    await this.changesets.setItem(actorId, suggestion.changesetId, {
      siteId: suggestion.siteId, definitionId: suggestion.definitionId, instanceType: suggestion.instanceType,
      locale: suggestion.locale, value: suggestion.valuePlain,
    });
    await this.resolve(actorId, suggestion, SuggestionStatus.applied, "changeset.suggestion_applied");
  }

  /** Closes a suggestion without using it: the changeset's author or whoever wrote the suggestion. */
  async dismiss(actorId: string, suggestionId: string): Promise<void> {
    const suggestion = await this.find(suggestionId);
    const changeset = await this.changesets.get(suggestion.changesetId);
    if (changeset.authorId !== actorId && suggestion.authorId !== actorId) {
      throw new ForbiddenException("Only the author of the changeset or of the suggestion can dismiss it");
    }
    await this.resolve(actorId, suggestion, SuggestionStatus.dismissed, "changeset.suggestion_dismissed");
  }

  /** An open suggestion; a resolved one can't be applied or dismissed again. */
  private async find(suggestionId: string): Promise<Suggestion> {
    const [suggestion] = await this.db.select().from(changesetSuggestions).where(eq(changesetSuggestions.id, suggestionId));
    if (!suggestion) throw new NotFoundException("Suggestion not found");
    if (suggestion.status !== SuggestionStatus.open) throw new ConflictException(`Suggestion is ${suggestion.status}`);
    return suggestion;
  }

  private async resolve(actorId: string, suggestion: Suggestion, status: SuggestionStatus, action: string): Promise<void> {
    await this.db.update(changesetSuggestions).set({ status, resolvedBy: actorId, resolvedAt: new Date() })
      .where(eq(changesetSuggestions.id, suggestion.id));
    await this.audit.record({
      actorId, action, target: suggestion.changesetId,
      details: { suggestionId: suggestion.id, siteId: suggestion.siteId, definitionId: suggestion.definitionId, instanceType: suggestion.instanceType, hasValue: suggestion.hasValue },
    });
  }
}
