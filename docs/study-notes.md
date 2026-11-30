# Study Notes: Guide Patterns Mapped to Code

Each row links a pattern from the guide to the place it appears in `mcp-sandbox/src/domain.ts` and to what you should expect in Clarra's .NET/Angular code.

| Guide pattern | Sandbox | Expected in Clarra (.NET/Angular) |
|---|---|---|
| Zero-trust auth pass-through (4.2.1) | `authenticate(token)`: every tool runs as the calling user | MCP request bearer JWT → `HttpContext.User`. No service account. |
| Tenant isolation (4.1) | `permissionsFor`: home tenant gets full rights | `ITenantEntity` + `HasQueryFilter(e => e.TenantId == _tenant.Id)` |
| Clarra Exchange cross-tenant access | `exchangeGrants` gives Bob Read on M-1 | Explicit resolver using `.IgnoreQueryFilters()` **plus** a secondary authorization check |
| Resource-based authorization | `requireMatter(user, id, perm)` | `IAuthorizationHandler<MatterRequirement, Matter>` + `IAuthorizationService.AuthorizeAsync` |
| Don't leak existence | Returns "not found" for a missing matter and for a forbidden one | Return 404, not 403, for cross-tenant ids |
| Field-level visibility | `rate` is stripped without BillingView | DTO projection or serializer contract per permission |
| Context-window economy (4.2.2) | Paginated `search_matters`, max 50, summary fields only | `Skip/Take` + projections; never return whole entities |
| Tool descriptions matter (4.2.3) | Descriptions say when to use each tool and what each field means | `[Description]` attributes on `[McpServerTool]` methods and parameters |
| HITL for writes (4.2.4) | `create_timeslip` needs `confirm=true`; `readOnlyHint` annotations | Same, or MCP elicitation; client-side approval |
| UTC deadlines (5.2) | `dueUtc` with Z, rendered in the court's IANA zone | `DateTimeOffset`/UTC + court `TimeZoneInfo`; watch for `DateTimeKind.Unspecified` |
| 0.1h timekeeping | Validation in `createTimeslip` | Decimal hours, UTBMS/LEDES codes |

## C# port sketch (csharp-sdk)
```csharp
builder.Services.AddMcpServer().WithHttpTransport().WithToolsFromAssembly();
app.MapMcp().RequireAuthorization();   // user JWT flows into tools

[McpServerToolType]
public class MatterTools(IMatterService matters)
{
    [McpServerTool(Name = "search_matters", ReadOnly = true)]
    [Description("Search matters the current user can read, including Exchange-shared ones. Paginated summary.")]
    public Task<PagedResult<MatterSummary>> Search(
        [Description("Name substring")] string? query, int offset = 0, int limit = 10)
        => matters.SearchAsync(query, offset, Math.Min(limit, 50));   // tenant filter applied by EF Core
}
```

## Code-review checklist (guide section 5)
- Cache keys include `TenantId` **and** the user or permission scope.
- No `DateTime` without a Kind for deadlines. Holiday and business-day math uses the court calendar.
- JSON custom-field filters on large grids are indexed (computed columns). Check the execution plans.
- AI summaries keep page citations and never invent dates.
- Every `.IgnoreQueryFilters()` has a justification and a second authorization check.

## Reading order
1. MCP spec: tools, transports (stdio vs Streamable HTTP), the authorization section (OAuth 2.1)
2. `modelcontextprotocol/csharp-sdk` samples (AspNetCoreMcpServer)
3. `modelcontextprotocol/servers`, to see tool schema style
4. Finbuckle.MultiTenant: tenant resolution strategies
5. `dotnet/ai-samples` and Semantic Kernel: Azure OpenAI structured outputs and RAG
