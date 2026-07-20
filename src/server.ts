/**
 * Claude Pinecone Memory Server
 *
 * A remote MCP (Model Context Protocol) server that gives Claude
 * persistent long-term memory backed by Pinecone vector search.
 *
 * Tools provided:
 *   - store_memory:    Save a new memory with metadata
 *   - recall_memories: Semantic search across all stored memories
 *   - delete_memory:   Remove a memory by its ID
 *   - memory_stats:    Get index usage stats
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import express, { Request, Response } from "express";
import { z } from "zod";

// ─── Config ──────────────────────────────────────────────────────────────────

const PORT = parseInt(process.env.PORT ?? "3456", 10);
const PINECONE_API_KEY = process.env.PINECONE_API_KEY ?? "";
const PINECONE_INDEX_HOST = process.env.PINECONE_INDEX_HOST ?? "";
const MCP_AUTH_TOKEN = process.env.MCP_AUTH_TOKEN ?? "";
const NAMESPACE = "memories";

if (!PINECONE_API_KEY) {
  console.error("❌ PINECONE_API_KEY is required. See .env.example");
  process.exit(1);
}
if (!PINECONE_INDEX_HOST) {
  console.error("❌ PINECONE_INDEX_HOST is required. See .env.example");
  process.exit(1);
}

// ─── Pinecone REST helpers ───────────────────────────────────────────────────

const pineconeHeaders = {
  "Api-Key": PINECONE_API_KEY,
  "Content-Type": "application/json",
  "X-Pinecone-API-Version": "2025-04",
};

const pineconeBase = `https://${PINECONE_INDEX_HOST}`;

/**
 * Upsert a record using Pinecone Integrated Inference.
 * Pinecone auto-embeds the `_content` field — no external embedding needed.
 */
async function upsertRecord(
  id: string,
  content: string,
  metadata: Record<string, string>
): Promise<{ ok: boolean; error?: string }> {
  const body: Record<string, string> = {
    id,
    _content: content,
    ...metadata,
  };

  const res = await fetch(
    `${pineconeBase}/records/namespaces/${NAMESPACE}/upsert`,
    { method: "POST", headers: pineconeHeaders, body: JSON.stringify(body) }
  );

  if (!res.ok) {
    const text = await res.text();
    return { ok: false, error: `Pinecone upsert failed (${res.status}): ${text}` };
  }
  return { ok: true };
}

/**
 * Semantic search using Integrated Inference.
 * Pinecone auto-embeds the query text.
 */
async function searchRecords(
  query: string,
  topK: number,
  filters?: Record<string, string>
): Promise<{ ok: boolean; results?: PineconeResult[]; error?: string }> {
  const searchBody: Record<string, unknown> = {
    query: {
      top_k: topK,
      inputs: { text: query },
    },
    fields: [
      "_content",
      "memory_type",
      "importance",
      "topic_tags",
      "stored_at",
    ],
  };

  // Add metadata filter if provided
  if (filters && Object.keys(filters).length > 0) {
    const filterConditions: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(filters)) {
      filterConditions[key] = { "$eq": value };
    }
    if (Object.keys(filterConditions).length === 1) {
      searchBody.filter = filterConditions;
    } else {
      searchBody.filter = { "$and": Object.entries(filterConditions).map(([k, v]) => ({ [k]: v })) };
    }
  }

  const res = await fetch(
    `${pineconeBase}/records/namespaces/${NAMESPACE}/search`,
    { method: "POST", headers: pineconeHeaders, body: JSON.stringify(searchBody) }
  );

  if (!res.ok) {
    const text = await res.text();
    return { ok: false, error: `Pinecone search failed (${res.status}): ${text}` };
  }

  const data = (await res.json()) as PineconeSearchResponse;
  return { ok: true, results: data.result?.hits ?? [] };
}

/**
 * Delete a record by ID.
 */
async function deleteRecord(
  id: string
): Promise<{ ok: boolean; error?: string }> {
  const res = await fetch(
    `${pineconeBase}/records/namespaces/${NAMESPACE}/records/${encodeURIComponent(id)}`,
    { method: "DELETE", headers: pineconeHeaders }
  );

  if (!res.ok) {
    const text = await res.text();
    return { ok: false, error: `Pinecone delete failed (${res.status}): ${text}` };
  }
  return { ok: true };
}

/**
 * Get index stats.
 */
async function getIndexStats(): Promise<{
  ok: boolean;
  stats?: Record<string, unknown>;
  error?: string;
}> {
  const res = await fetch(`${pineconeBase}/describe_index_stats`, {
    method: "POST",
    headers: pineconeHeaders,
    body: JSON.stringify({}),
  });

  if (!res.ok) {
    const text = await res.text();
    return { ok: false, error: `Pinecone stats failed (${res.status}): ${text}` };
  }
  return { ok: true, stats: (await res.json()) as Record<string, unknown> };
}

// ─── Types ───────────────────────────────────────────────────────────────────

interface PineconeResult {
  _id: string;
  _score: number;
  fields?: Record<string, string>;
}

interface PineconeSearchResponse {
  result?: {
    hits?: PineconeResult[];
  };
}

// ─── MCP Server Factory ─────────────────────────────────────────────────────

function createMemoryServer(): McpServer {
  const server = new McpServer({
    name: "claude-pinecone-memory",
    version: "1.0.0",
  });

  // ── Tool: store_memory ───────────────────────────────────────────────────

  server.tool(
    "store_memory",
    "Store a memory, fact, preference, decision, or contextual note for long-term recall. " +
      "Use this whenever the user shares something worth remembering across conversations.",
    {
      content: z
        .string()
        .describe(
          "The memory to store. Write in clear, self-contained language so it makes sense without context."
        ),
      memory_type: z
        .enum([
          "fact",
          "preference",
          "decision",
          "correction",
          "context",
          "summary",
          "emotional",
          "relationship",
        ])
        .describe("Category of this memory"),
      importance: z
        .enum(["low", "medium", "high", "critical"])
        .describe(
          "How important this memory is. Use 'critical' sparingly — for core identity, values, or life events."
        ),
      topic_tags: z
        .string()
        .describe(
          "Comma-separated topic keywords for this memory (e.g. 'music, jazz, preferences')"
        ),
    },
    async ({ content, memory_type, importance, topic_tags }) => {
      const id = `mem_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const stored_at = new Date().toISOString();

      const result = await upsertRecord(id, content, {
        memory_type,
        importance,
        topic_tags,
        stored_at,
      });

      if (!result.ok) {
        return { content: [{ type: "text" as const, text: `❌ Failed to store memory: ${result.error}` }] };
      }

      return {
        content: [
          {
            type: "text" as const,
            text: [
              `✅ Memory stored successfully.`,
              `   ID: ${id}`,
              `   Type: ${memory_type}`,
              `   Importance: ${importance}`,
              `   Tags: ${topic_tags}`,
              `   Stored at: ${stored_at}`,
            ].join("\n"),
          },
        ],
      };
    }
  );

  // ── Tool: recall_memories ────────────────────────────────────────────────

  server.tool(
    "recall_memories",
    "Search for relevant memories using semantic similarity. " +
      "Use this at the start of conversations to load context, or when the user asks about past topics.",
    {
      query: z
        .string()
        .describe(
          "Natural language description of what to recall (e.g. 'user preferences about music' or 'project decisions from last week')"
        ),
      top_k: z
        .number()
        .min(1)
        .max(20)
        .default(5)
        .describe("Number of memories to retrieve (1-20)"),
      filter_type: z
        .enum([
          "fact",
          "preference",
          "decision",
          "correction",
          "context",
          "summary",
          "emotional",
          "relationship",
          "",
        ])
        .optional()
        .describe("Optionally filter by memory type. Leave empty for all types."),
      filter_importance: z
        .enum(["low", "medium", "high", "critical", ""])
        .optional()
        .describe(
          "Optionally filter by importance level. Leave empty for all levels."
        ),
    },
    async ({ query, top_k, filter_type, filter_importance }) => {
      const filters: Record<string, string> = {};
      if (filter_type && filter_type !== "") filters.memory_type = filter_type;
      if (filter_importance && filter_importance !== "") filters.importance = filter_importance;

      const result = await searchRecords(query, top_k, Object.keys(filters).length > 0 ? filters : undefined);

      if (!result.ok) {
        return { content: [{ type: "text" as const, text: `❌ Memory recall failed: ${result.error}` }] };
      }

      const hits = result.results ?? [];

      if (hits.length === 0) {
        return {
          content: [
            {
              type: "text" as const,
              text: `No memories found matching: "${query}"`,
            },
          ],
        };
      }

      const formatted = hits.map((hit, i) => {
        const f = hit.fields ?? {};
        return [
          `── Memory ${i + 1} ──────────────────`,
          `Content:    ${f._content ?? "(no content)"}`,
          `Type:       ${f.memory_type ?? "unknown"}`,
          `Importance: ${f.importance ?? "unknown"}`,
          `Tags:       ${f.topic_tags ?? "none"}`,
          `Stored:     ${f.stored_at ?? "unknown"}`,
          `ID:         ${hit._id}`,
          `Relevance:  ${(hit._score * 100).toFixed(1)}%`,
        ].join("\n");
      });

      return {
        content: [
          {
            type: "text" as const,
            text: `Found ${hits.length} memor${hits.length === 1 ? "y" : "ies"} for: "${query}"\n\n${formatted.join("\n\n")}`,
          },
        ],
      };
    }
  );

  // ── Tool: delete_memory ──────────────────────────────────────────────────

  server.tool(
    "delete_memory",
    "Delete a specific memory by its ID. Use when the user asks to forget something or a memory is outdated/incorrect.",
    {
      memory_id: z
        .string()
        .describe("The ID of the memory to delete (e.g. 'mem_1721234567890_abc123')"),
    },
    async ({ memory_id }) => {
      const result = await deleteRecord(memory_id);

      if (!result.ok) {
        return { content: [{ type: "text" as const, text: `❌ Failed to delete memory: ${result.error}` }] };
      }

      return {
        content: [
          { type: "text" as const, text: `✅ Memory deleted: ${memory_id}` },
        ],
      };
    }
  );

  // ── Tool: memory_stats ───────────────────────────────────────────────────

  server.tool(
    "memory_stats",
    "Get statistics about the memory store — total memories, index usage, etc.",
    {},
    async () => {
      const result = await getIndexStats();

      if (!result.ok) {
        return { content: [{ type: "text" as const, text: `❌ Failed to get stats: ${result.error}` }] };
      }

      const stats = result.stats as {
        totalRecordCount?: number;
        namespaces?: Record<string, { recordCount?: number }>;
        dimension?: number;
        indexFullness?: number;
      };

      const namespaceInfo = stats.namespaces?.[NAMESPACE];
      const lines = [
        `📊 Memory Store Statistics`,
        `────────────────────────────`,
        `Total records:  ${stats.totalRecordCount ?? "unknown"}`,
        `Memories:       ${namespaceInfo?.recordCount ?? "unknown"}`,
        `Dimensions:     ${stats.dimension ?? "unknown"}`,
        `Index fullness: ${stats.indexFullness !== undefined ? (stats.indexFullness * 100).toFixed(2) + "%" : "unknown"}`,
      ];

      return {
        content: [{ type: "text" as const, text: lines.join("\n") }],
      };
    }
  );

  return server;
}

// ─── Express App ─────────────────────────────────────────────────────────────

const app = express();
app.use(express.json());

/**
 * Simple bearer-token auth middleware for the MCP endpoint.
 * If MCP_AUTH_TOKEN is set, requests must include:
 *   Authorization: Bearer <token>
 */
function authMiddleware(req: Request, res: Response, next: () => void): void {
  if (!MCP_AUTH_TOKEN) {
    next();
    return;
  }

  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    res.status(401).json({ error: "Missing or invalid Authorization header" });
    return;
  }

  const token = authHeader.slice(7);
  if (token !== MCP_AUTH_TOKEN) {
    res.status(403).json({ error: "Invalid token" });
    return;
  }

  next();
}

// Health check endpoint
app.get("/", (_req: Request, res: Response) => {
  res.json({
    name: "claude-pinecone-memory",
    status: "running",
    version: "1.0.0",
    endpoints: {
      mcp: "/mcp (POST)",
      health: "/ (GET)",
    },
  });
});

// MCP endpoint — stateless mode (new server instance per request)
app.post("/mcp", authMiddleware, async (req: Request, res: Response) => {
  const server = createMemoryServer();

  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined, // stateless — no session tracking
  });

  res.on("close", () => {
    transport.close().catch(() => {});
    server.close().catch(() => {});
  });

  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (err) {
    console.error("MCP request error:", err);
    if (!res.headersSent) {
      res.status(500).json({ error: "Internal server error" });
    }
  }
});

// Handle GET /mcp for SSE (required by MCP spec, but we return 405 in stateless mode)
app.get("/mcp", (_req: Request, res: Response) => {
  res.status(405).json({
    error: "SSE not supported in stateless mode. Use POST /mcp for tool calls.",
  });
});

// Handle DELETE /mcp for session termination (not needed in stateless mode)
app.delete("/mcp", (_req: Request, res: Response) => {
  res.status(405).json({
    error: "Session termination not supported in stateless mode.",
  });
});

// ─── Start ───────────────────────────────────────────────────────────────────

app.listen(PORT, () => {
  console.log(`
╔══════════════════════════════════════════════════╗
║   Claude Pinecone Memory Server                 ║
║──────────────────────────────────────────────────║
║   MCP endpoint:  http://localhost:${PORT}/mcp      ║
║   Health check:  http://localhost:${PORT}/          ║
║   Auth:          ${MCP_AUTH_TOKEN ? "enabled ✓" : "disabled ⚠️"}                       ║
╚══════════════════════════════════════════════════╝
  `);
});
