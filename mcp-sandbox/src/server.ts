// Sample MCP server exposing a few Clarra-style tools over stdio.
// The user's token comes from CLARRA_USER_TOKEN (in production: the OAuth2 bearer
// token on the Streamable HTTP request), so every call runs as that user.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import * as d from "./domain.js";

const server = new McpServer({ name: "clarra-sandbox", version: "0.1.0" });
const user = () => d.authenticate(process.env.CLARRA_USER_TOKEN);
const json = (v: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(v, null, 2) }] });
const fail = (e: unknown) => ({ isError: true, content: [{ type: "text" as const, text: (e as Error).message }] });

server.registerTool(
  "search_matters",
  {
    description:
      "Search litigation matters the current user can read, including matters shared with them via Clarra Exchange. " +
      "Returns a paginated summary (id, name, type, status), not full records. Use get-style tools for detail.",
    inputSchema: {
      query: z.string().optional().describe("Case-insensitive substring of the matter name"),
      status: z.enum(["Intake", "Discovery", "Trial", "Settled"]).optional(),
      offset: z.number().int().min(0).default(0),
      limit: z.number().int().min(1).max(50).default(10).describe("Page size, max 50 to protect the context window"),
    },
    annotations: { readOnlyHint: true },
  },
  async (args) => { try { return json(d.searchMatters(user(), args)); } catch (e) { return fail(e); } },
);

server.registerTool(
  "list_upcoming_deadlines",
  {
    description:
      "List future court deadlines for one matter, soonest first. Each deadline has dueUtc (authoritative) and " +
      "dueInCourtTime (formatted in the court's time zone). 'verified' is false for unconfirmed docket entries.",
    inputSchema: { matterId: z.string().describe("Matter id, e.g. M-1, from search_matters") },
    annotations: { readOnlyHint: true },
  },
  async ({ matterId }) => { try { return json(d.listUpcomingDeadlines(user(), matterId)); } catch (e) { return fail(e); } },
);

server.registerTool(
  "get_timeslips",
  {
    description: "List timeslips logged on a matter. Hourly rates are included only if the user has BillingView rights.",
    inputSchema: { matterId: z.string() },
    annotations: { readOnlyHint: true },
  },
  async ({ matterId }) => { try { return json(d.getTimeslips(user(), matterId)); } catch (e) { return fail(e); } },
);

server.registerTool(
  "create_timeslip",
  {
    description:
      "Log billable time on a matter as the current user. WRITE operation: call first with confirm=false to get a " +
      "preview, show it to the user, and only call again with confirm=true after they explicitly approve.",
    inputSchema: {
      matterId: z.string(),
      hours: z.number().describe("Hours in 0.1 increments (6 minutes), e.g. 1.2"),
      utbmsCode: z.string().regex(/^[A-Z]\d{3}$/).describe("UTBMS task code, e.g. L310"),
      narrative: z.string().min(5).max(500),
      confirm: z.boolean().default(false).describe("Must be true, after user approval, to actually save"),
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  async ({ confirm, ...input }) => {
    try {
      if (!confirm) return json({ preview: input, note: "Not saved. Ask the user to confirm, then retry with confirm=true." });
      return json(d.createTimeslip(user(), input));
    } catch (e) { return fail(e); }
  },
);

await server.connect(new StdioServerTransport());
