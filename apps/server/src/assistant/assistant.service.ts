import { BadRequestException, ForbiddenException, HttpException, HttpStatus, Injectable, NotFoundException, ServiceUnavailableException } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { ArcanaTools, type ToolCaller } from "../mcp/tools";
import { AuditService } from "../audit/audit.service";
import { PermissionsService } from "../permissions/permissions.service";
import type { SessionUser } from "../auth/auth.service";
import { ASSISTANT_MODEL, AssistantSettingsService } from "./assistant-settings.service";

type Message = Anthropic.Beta.Messages.BetaMessageParam;
type ToolDef = { description: string; input: z.ZodRawShape; run: (caller: ToolCaller, args: never) => Promise<unknown> };

/** A bound on cost: tool calls answered per question before the assistant must reply. */
const MAX_STEPS = 10;
/** Tool results longer than this are cut, and the model is told so it can ask for less. */
const MAX_TOOL_RESULT_CHARS = 60_000;
const CONVERSATION_TTL_MS = 60 * 60_000;
/** Questions per person per hour: the key's bill and the server's memory stay bounded. */
export const QUESTIONS_PER_HOUR = 30;

const SYSTEM_PROMPT = `You are the assistant built into sfcc-arcana, the tool where a team keeps the Salesforce B2C Commerce site preferences of their sites, reviews every change in a changeset and publishes it.

You act as the signed-in person, with their permissions: you see only what they may see. Use the tools to look things up instead of guessing; quote attribute ids, sites and instance types exactly as the tools return them.

When you are allowed to propose changes, you can draft a changeset, put values in it and send it for review. Before you write values, check the preference's type and the current values, and tell the person what you are about to set (site, instance type, old and new value). Send a changeset for review only when they agree. People approve and publish; you never can, so never say a change is live.

Secret values are never available to you and can't be set through you: tell the person to handle them in the app.

Answer in the person's language, briefly.`;

function toolDefinitions(available: Record<string, ToolDef>): Anthropic.Beta.Messages.BetaTool[] {
  return Object.entries(available).map(([name, tool]) => {
    const { $schema: _schema, ...schema } = z.toJSONSchema(z.object(tool.input)) as Record<string, unknown>;
    return { name, description: tool.description, input_schema: schema as Anthropic.Beta.Messages.BetaTool.InputSchema };
  });
}

function replyWhenDone(stopReason: Anthropic.Beta.Messages.BetaMessage["stop_reason"], text: string, step: number): string | null {
  if (stopReason === "refusal") return text || "The model declined to answer this.";
  if (stopReason !== "tool_use") return text;
  if (step === MAX_STEPS) return text || "I stopped here to keep the cost down: ask me to go on, or narrow the question.";
  return null;
}

async function answerToolCall(block: Anthropic.Beta.Messages.BetaToolUseBlock, tool: ToolDef | undefined, caller: ToolCaller): Promise<{ ok: boolean; changesetId?: string; result: Anthropic.Beta.Messages.BetaToolResultBlockParam }> {
  const parsed = tool ? z.object(tool.input).safeParse(block.input) : null;
  if (!tool || !parsed?.success) {
    return { ok: false, result: { type: "tool_result", tool_use_id: block.id, is_error: true, content: tool ? `Invalid input: ${parsed?.error?.message}` : "Unknown tool" } };
  }
  try {
    let output = JSON.stringify(await tool.run(caller, parsed.data as never));
    const changesetId = block.name === "create_changeset" ? (JSON.parse(output) as { id: string }).id : undefined;
    if (output.length > MAX_TOOL_RESULT_CHARS) output = `${output.slice(0, MAX_TOOL_RESULT_CHARS)}… (cut: ask for fewer items)`;
    return { ok: true, changesetId, result: { type: "tool_result", tool_use_id: block.id, content: output } };
  } catch (error) {
    return { ok: false, result: { type: "tool_result", tool_use_id: block.id, is_error: true, content: (error as Error).message } };
  }
}

interface Conversation { userId: string; messages: Message[]; touchedAt: number }

/**
 * The assistant inside the app: a tool loop on the Messages API, run on the server with the admin's Anthropic key, over
 * the same tools as the MCP server and with the person's own permissions. Conversations live in memory for an hour.
 */
@Injectable()
export class AssistantService {
  /** Replaced in tests with a client that answers from a script. */
  createClient = (apiKey: string) => new Anthropic({ apiKey });
  // ponytail: conversations in process memory, like live presence: one app container; a table if replicas are needed.
  private readonly conversations = new Map<string, Conversation>();
  private readonly askedAt = new Map<string, number[]>();

  constructor(
    private readonly settings: AssistantSettingsService,
    private readonly tools: ArcanaTools,
    private readonly audit: AuditService,
    private readonly perms: PermissionsService,
  ) {}

  /** Counts this question against the person's hourly allowance, refusing it once the allowance is used. */
  private takeQuestion(userId: string) {
    const since = Date.now() - 60 * 60_000;
    const recent = (this.askedAt.get(userId) ?? []).filter((at) => at > since);
    if (recent.length >= QUESTIONS_PER_HOUR) {
      throw new HttpException(`You have asked ${QUESTIONS_PER_HOUR} questions in the last hour: try again later`, HttpStatus.TOO_MANY_REQUESTS);
    }
    this.askedAt.set(userId, [...recent, Date.now()]);
  }

  async status() {
    const runtime = await this.settings.runtime();
    return runtime ? { enabled: true, maxLevel: runtime.maxLevel } : { enabled: false, maxLevel: null };
  }

  async chat(user: SessionUser, input: { conversationId?: string; message: string; site?: string }) {
    const runtime = await this.settings.runtime();
    if (!runtime) throw new ServiceUnavailableException("The assistant is off: an admin can turn it on in Administration → Assistant");
    if (!(await this.perms.can(user.id, "read"))) throw new ForbiddenException("The assistant needs a role that can read preferences");
    this.forgetOld();
    const conversationId = input.conversationId ?? randomUUID();
    const conversation = this.conversations.get(conversationId) ?? { userId: user.id, messages: [], touchedAt: Date.now() };
    if (conversation.userId !== user.id) throw new NotFoundException("Conversation not found");
    if (!input.message.trim()) throw new BadRequestException("Write a question");
    this.takeQuestion(user.id);

    const caller: ToolCaller = { user, level: runtime.maxLevel, via: "assistant" };
    const available: Record<string, ToolDef> = runtime.maxLevel === "propose" ? { ...this.tools.read, ...this.tools.propose } : { ...this.tools.read };
    const toolDefs = toolDefinitions(available);
    const client = this.createClient(runtime.apiKey);
    const messages = [...conversation.messages, { role: "user", content: input.message } as Message];
    const used: { name: string; ok: boolean }[] = [];
    const changesetIds = new Set<string>();
    let reply = "";

    for (let step = 0; step <= MAX_STEPS; step++) {
      let response = await client.beta.messages.create({
        model: ASSISTANT_MODEL,
        max_tokens: 16000,
        system: input.site ? `${SYSTEM_PROMPT}\n\nThe person is looking at site ${input.site} right now: assume it when they don't name a site.` : SYSTEM_PROMPT,
        tools: toolDefs,
        messages,
        output_config: { effort: runtime.effort },
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
      });
      messages.push({ role: "assistant", content: response.content });
      let text = response.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("\n").trim();
      let finalReply = replyWhenDone(response.stop_reason, text, step);
      if (finalReply !== null) { reply = finalReply; break; }

      let results: Anthropic.Beta.Messages.BetaToolResultBlockParam[] = [];
      for (let block of response.content) {
        if (block.type !== "tool_use") continue;
        let call = await answerToolCall(block, available[block.name], caller);
        used.push({ name: block.name, ok: call.ok });
        if (call.ok && block.name === "create_changeset") changesetIds.add(call.changesetId as string);
        results.push(call.result);
      }
      messages.push({ role: "user", content: results });
    }

    this.conversations.set(conversationId, { userId: user.id, messages, touchedAt: Date.now() });
    await this.audit.record({ actorId: user.id, action: "assistant.asked", details: { conversationId, tools: used.map((u) => u.name), changesets: [...changesetIds] } });
    return { conversationId, reply, tools: used, changesetIds: [...changesetIds] };
  }

  private forgetOld() {
    const limit = Date.now() - CONVERSATION_TTL_MS;
    for (const [id, c] of this.conversations) if (c.touchedAt < limit) this.conversations.delete(id);
  }
}
