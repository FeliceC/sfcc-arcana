import { All, Controller, Req, Res } from "@nestjs/common";
import type { FastifyReply, FastifyRequest } from "fastify";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { ApiTokensService } from "../tokens/api-tokens.service";
import { ArcanaTools, type ToolCaller } from "./tools";

/**
 * MCP over Streamable HTTP at /api/mcp, stateless: each request carries a personal API token (Authorization: Bearer arc_…)
 * and runs as its owner. Tools are filtered by the token's level.
 */
@Controller("mcp")
export class McpController {
  constructor(private readonly tokens: ApiTokensService, private readonly tools: ArcanaTools) {}

  @All()
  async handle(@Req() req: FastifyRequest, @Res() reply: FastifyReply) {
    const header = req.headers.authorization ?? "";
    const resolved = header.startsWith("Bearer ") ? await this.tokens.resolve(header.slice(7).trim()) : null;
    if (!resolved) {
      return reply.code(401).header("WWW-Authenticate", 'Bearer realm="sfcc-arcana"')
        .send({ jsonrpc: "2.0", error: { code: -32001, message: "A valid sfcc-arcana API token is required" }, id: null });
    }
    const caller: ToolCaller = { user: resolved.user, level: resolved.level, via: `mcp:${resolved.tokenName}` };
    const server = new McpServer({ name: "sfcc-arcana", version: "0.1.0" });
    const allowed = caller.level === "propose" ? { ...this.tools.read, ...this.tools.propose } : this.tools.read;
    for (const [name, tool] of Object.entries(allowed)) {
      server.registerTool(name, { description: tool.description, inputSchema: tool.input }, async (args: unknown) => {
        try {
          const result = await (tool.run as (c: ToolCaller, a: unknown) => Promise<unknown>)(caller, args ?? {});
          return { content: [{ type: "text" as const, text: JSON.stringify(result, null, 2) }] };
        } catch (e) {
          return { isError: true, content: [{ type: "text" as const, text: (e as Error).message }] };
        }
      });
    }
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    reply.hijack();
    reply.raw.on("close", () => { void transport.close(); void server.close(); });
    await server.connect(transport);
    await transport.handleRequest(req.raw, reply.raw, req.body);
  }
}
