# Tenant Isolation & Clarra Exchange

> **What this document is based on:** the real Clarra code is private and isn't in this repo.
> Part A explains how the sandbox in this repo works (checked against the code).
> Part B describes what to expect in Clarra, based on the onboarding guide plus standard ASP.NET Core and EF Core practice.
> Confirm Part B on Day 1.

## The problem in one paragraph
Every law firm is a **tenant**. Its matters, contacts, documents and billing must never be visible to another firm. **Clarra Exchange** deliberately breaks that wall for specific matters: Firm A can invite co-counsel at Firm B, experts or clients to one matter, with limited rights. Firm A keeps owning the data. So the system needs a strong default ("only your tenant") plus a narrow, audited exception ("this user, this matter, these permissions").

## Part A: The sandbox (`mcp-sandbox/src/domain.ts`)

### Data model
| Data | Isolation key |
|---|---|
| `Matter` | `tenantId` (the owning firm) |
| `Deadline`, `Timeslip` | `matterId`. They inherit the tenant through their matter |
| `exchangeGrants` | `{ matterId, userId, perms[] }`: a grant to one *user*, not to a whole firm |
| `UserContext` | `homeTenantId` comes from the token, never from input |

### The single decision point
```ts
permissionsFor(user, matter):
  matter.tenantId === user.homeTenantId → [Read, Write, BillingView]   // home firm
  else exchange grant for (matter, user) → grant.perms                 // Exchange guest
  else → []                                                            // invisible
```
Every read and write goes through this function, either directly or through `requireMatter`. That's the key design property: **one function decides access**, so the rule can't drift between endpoints.

### How each kind of access is enforced
- **Lists** (`search_matters`): keep only matters with `Read`, *then* apply search filters and pagination. The `total` count therefore never reveals hidden matters.
- **Single resources** (`requireMatter`): missing and forbidden both return "not found". Bob can't tell whether `M-2` exists.
- **Child records** (deadlines, timeslips): authorized through their parent matter, so there's never a separate tenant check that could be forgotten.
- **Field-level** (`get_timeslips`): an Exchange guest without `BillingView` gets timeslips with `rate` removed. Being able to see a matter doesn't mean seeing everything on it.
- **Writes** (`create_timeslip`): need `Write`. Bob's grant is read-only, so his write is refused even though he can see the matter.
- **Flagging** (`sharedViaExchange: true`): tells the client that a result belongs to another firm, which is useful for UI badges and for an LLM's answers.

### Scenario table (all covered by `test/smoke.ts`)
| User | M-1 (Firm A, shared to Bob read-only) | M-2 (Firm A) | M-3 (Firm B) |
|---|---|---|---|
| Alice (Firm A) | Full, sees rates | Full | Not found |
| Bob (Firm B) | Read, no rates, no writes | Not found | Full |

### Sandbox simplifications
- Children don't store `tenantId`. Real schemas usually put it on *every* table, so a global query filter can apply without joins.
- No grant expiry, no grant revocation, no audit log, no invitation flow.
- Exchange guests are users of another *Clarra tenant*. Real Exchange also has external clients and experts who may not belong to any firm.

## Part B: What to expect in Clarra (confirm this)

### Layer 1: Tenant resolution (per request)
```csharp
public class TenantResolutionMiddleware(RequestDelegate next)
{
    public async Task Invoke(HttpContext ctx, ITenantContext tenant, IMembershipService members)
    {
        var home = ctx.User.FindFirst("tenant_id")?.Value;            // from JWT
        var requested = ctx.Request.Headers["X-Tenant-Id"].FirstOrDefault() ?? home;
        if (requested != home && !await members.HasExchangeAccess(ctx.User, requested))
        { ctx.Response.StatusCode = 404; return; }                    // header is a request, not proof
        tenant.Set(requested, isExchange: requested != home);
        await next(ctx);
    }
}
```
It might be a custom implementation or Finbuckle.MultiTenant (claim, header or subdomain strategies). Either way, `ITenantContext` should be **scoped per request** and never static.

### Layer 2: EF Core global query filters
```csharp
modelBuilder.Entity<Matter>().HasQueryFilter(m => m.TenantId == _tenant.Id);
// often applied to every ITenantEntity by reflection in OnModelCreating
```
- Filters also apply to `Include()` navigations, but **not** to raw SQL (`FromSqlRaw`), Dapper or stored procedures. Those need a manual `TenantId` predicate.
- Inserts: a `SaveChanges` interceptor usually stamps `TenantId` and rejects changes to it.
- Defence in depth might add **SQL Server Row-Level Security** using `SESSION_CONTEXT('TenantId')`. Ask whether it's used.

### Layer 3: Exchange (deliberate cross-tenant access)
Likely shape:
```
ExchangeWorkspace / MatterShare (MatterId, OwnerTenantId)
ExchangeParticipant (ShareId, UserId or ExternalEmail, Role, Permissions, ExpiresAt, RevokedAt)
```
- Reads of a shared matter happen in the **owner tenant's** data. Expect either (a) switching the request's tenant to the owner (the `X-Tenant-Id` header) after checking the share, or (b) a dedicated resolver that uses `.IgnoreQueryFilters()` **plus** an explicit share check.
- **Matter-level authorization** decides Read, Write and BillingView (`IAuthorizationHandler<MatterRequirement, Matter>`). A guest switched into Firm A's tenant must **not** get Firm A member rights on other matters. The tenant switch has to be limited to the shared matters. This is the most common bug to look for.
- **Field-level visibility:** rates, internal notes, privileged documents and other clients' data get hidden through DTO projection by permission, not by the Angular UI hiding them.
- **Audit:** every guest access to Firm A's data should be logged in an immutable store (who, what, when, through which share).

### Layer 4: Everything outside the database
Isolation also has to hold in places EF filters don't reach:
| Area | Risk | What correct looks like |
|---|---|---|
| Cache (Redis/MemoryCache) | `matter_summary_123` shared globally | Key includes `tenantId` + `userId` or permission scope |
| Blob storage | Guessable blob URLs | Per-tenant container or prefix; short-lived SAS tokens issued after the authorization check |
| Background jobs | No HTTP context, so no tenant | Job payload carries `TenantId`, worker sets `ITenantContext` explicitly; `IgnoreQueryFilters` only with a reason |
| Search / vector index (AI) | RAG retrieves chunks from another firm | Every chunk tagged with `tenantId` and `matterId`; filter at query time by the user's *accessible matter set* |
| MCP tools | Service account bypasses filters | Run under the user's token (see `authentication.md`) |
| Webhooks / integrations | Inbound event mapped to the wrong tenant | Resolve tenant from a stored subscription id, never from payload text |
| Logs / telemetry | PII from several tenants in one place | Tag with `tenantId`; redact sensitive content |

### Code review checklist
- [ ] New entity implements `ITenantEntity`, or is reachable only through one.
- [ ] Every `.IgnoreQueryFilters()`, raw SQL or Dapper call has an explicit tenant or share predicate.
- [ ] Tenant and user ids come from claims or `ITenantContext`, never from request bodies or query strings.
- [ ] A cross-tenant id returns 404 (not 403), and list totals don't count hidden rows.
- [ ] Exchange guests are checked per matter, not per tenant.
- [ ] DTOs for guests leave out restricted fields on the server side.
- [ ] Cache keys, blob paths and vector filters include tenant and permission scope.
- [ ] Tests cover "user from Firm B tries Firm A id" for each new endpoint.

## Questions for Day 1
1. Custom tenant middleware, or Finbuckle? How does a guest pick a shared matter: header, route, or a separate workspace id?
2. Is there one database with `TenantId` columns, or a database (or schema) per tenant for Enterprise firms?
3. Is SQL Row-Level Security used as a second line of defence?
4. How are Exchange shares modelled, and how do external non-Clarra users (clients, experts) sign in?
5. How do the AI and vector search pipelines enforce matter-level access when retrieving chunks?
6. Is there a shared test helper for writing cross-tenant leak tests?
