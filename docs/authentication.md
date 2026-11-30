# Authentication & Authorization

> **What this document is based on:** the real Clarra code is private and isn't in this repo.
> Part A explains how the sandbox in this repo actually works (checked against the code).
> Part B describes what to expect in Clarra, based on the onboarding guide plus standard ASP.NET Core and MCP practice.
> Confirm Part B against the real repo on Day 1. The questions at the end are a starting point.

## Part A: The sandbox (`mcp-sandbox/`)

### 1. Where identity comes from
`src/server.ts`
```ts
const user = () => d.authenticate(process.env.CLARRA_USER_TOKEN);
```
- Transport is stdio, so there are no HTTP headers. The token is passed as an env var when the client starts the server process.
- `user()` is called **inside each tool handler**, so every tool call is authenticated again. Nothing is cached.

### 2. Token → user
`src/domain.ts`
```ts
const users = { "tok-alice": { userId: "alice", homeTenantId: "firmA" },
                "tok-bob":   { userId: "bob",   homeTenantId: "firmB" } };
export function authenticate(token) { ... throw "Unauthorized" if unknown }
```
- This is a lookup table standing in for JWT validation. The `UserContext` it returns (`userId`, `homeTenantId`) plays the role of the claims principal (`sub` and `tenant_id`).

### 3. Authorization: two layers
1. **Tenant/Exchange rights:** `permissionsFor(user, matter)`
   - The user is in the matter's home tenant → `Read, Write, BillingView`.
   - Otherwise → whatever an `exchangeGrants` entry gives that user (Bob: `Read` on M-1). With no grant → nothing.
2. **Per-resource check:** `requireMatter(user, matterId, perm)`
   - It throws `Matter X not found` both when the matter doesn't exist and when the user lacks the permission. That way, nobody can probe for matter ids in other tenants.

### 4. Where the checks are applied
| Tool | Check |
|---|---|
| `search_matters` | Filters to matters where the user has `Read` (like a global query filter) |
| `list_upcoming_deadlines` | `requireMatter(..., "Read")` |
| `get_timeslips` | `Read`. The `rate` field is removed unless the user has `BillingView` |
| `create_timeslip` | `Write`, plus `confirm=true` (human in the loop). `userId` is taken from the token, **never from the input** |

### 5. Flow
```
MCP client ──(spawn, env CLARRA_USER_TOKEN)──► server.ts
  tool call ─► user() ─► authenticate(token) ─► UserContext
            ─► domain fn ─► permissionsFor / requireMatter ─► data (filtered/projected)
```

### 6. Sandbox shortcuts that real code must not take
- Static tokens, no expiry, no signature check.
- One identity per process. A remote HTTP server must resolve identity per request.
- Grants live in memory, and there's no audit log.

## Part B: What to expect in Clarra (confirm this)

### Users signing in (Angular SPA → API)
- **Enterprise tier:** SSO through **Azure Entra ID** (OIDC), probably with MSAL Angular. **Free/Essentials:** Clarra's own login with MFA (email; SMS or Authenticator on Essentials and up).
- An Angular `HttpInterceptor` attaches `Authorization: Bearer <jwt>` and the active `X-Tenant-Id` / `X-Workspace-Id` headers.

### API side (ASP.NET Core)
```csharp
builder.Services.AddAuthentication(JwtBearerDefaults.AuthenticationScheme)
    .AddJwtBearer(o => { o.Authority = ...; o.Audience = ...; });   // or Microsoft.Identity.Web
app.UseAuthentication();
app.UseMiddleware<TenantResolutionMiddleware>(); // claim / subdomain / header → ITenantContext
app.UseAuthorization();
```
- **Tenant resolution:** if the `X-Tenant-Id` header points at a tenant other than the user's home tenant, it must be checked against the user's Exchange memberships. A header must never be trusted on its own.
- **Data isolation:** EF Core `HasQueryFilter(e => e.TenantId == tenant.Id)` on `ITenantEntity`.
- **Matter-level authorization:** `IAuthorizationHandler<MatterRequirement, Matter>` returning Read / Write / BillingView.

### MCP server (zero-trust pass-through)
- Remote transport is Streamable HTTP. Under the MCP authorization spec the server is an **OAuth 2.1 resource server**. It publishes protected-resource metadata pointing at Entra ID (or Clarra's identity provider), and clients such as Claude Desktop, ChatGPT or Copilot get a user token by authorization code + PKCE.
- `app.MapMcp().RequireAuthorization()`. Tools then call the same domain services under `HttpContext.User`, so tenant filters and matter authorization apply automatically.
- If the MCP server is a separate gateway in front of the REST API: watch for **on-behalf-of** token exchange versus forwarding the token directly. Check the audience; tokens issued for the MCP server shouldn't be accepted by the API unless that's intended.
- Feature gating: MCP/REST access is **Enterprise only**, so expect a subscription check in the auth pipeline.

### Things to look for in code review
- `[AllowAnonymous]` and `.IgnoreQueryFilters()`: is each one justified?
- User or tenant ids taken from request bodies instead of claims.
- Cache keys without tenant and user scope.
- 403 vs 404 responses that let someone probe matters in other tenants.
- Refresh-token storage for integrations (iManage, Graph). That's separate from user authentication but just as sensitive.

## Questions for Day 1
1. Is identity Entra ID only, or is there an in-house IdP (IdentityServer/Duende, OpenIddict, Auth0, B2C) for non-SSO tiers?
2. Where is the tenant resolved: claim, subdomain or header? How are Exchange tenant switches checked?
3. Is the MCP server inside the main API, or a separate gateway? Does it forward tokens or use OBO?
4. Which MCP auth flow do Claude Desktop, ChatGPT and Copilot use, and is there dynamic client registration?
5. Where are the authorization policies and handlers defined (project or folder names)?
