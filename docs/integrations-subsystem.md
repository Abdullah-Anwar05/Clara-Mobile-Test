# Integrations Subsystem (250+ REST APIs, DMS, Calendars, Storage, Zapier)

> **What this document is based on:** the real Clarra code is private and isn't in this repo, and **the sandbox has no integrations at all**.
> Everything here is the expected design, based on the onboarding guide (sections 2.3, 3.2 item 4 and 4.1) plus
> standard .NET, Azure and OAuth2 practice. Confirm it on Day 1.

## Two directions
| Direction | What | Examples |
|---|---|---|
| **Outbound** (Clarra calls others for a firm) | Connectors acting for a user or firm | iManage, NetDocuments, SharePoint and OneDrive, Google Drive, Outlook and Microsoft Graph calendar, Google Calendar |
| **Inbound** (others call Clarra) | Clarra's public REST API, webhooks, Zapier, MCP | Firm scripts, Zapier zaps, Claude Desktop, ChatGPT or Copilot through MCP |

Plan gating (guide 2.3):
- Essentials: Microsoft 365 calendar sync.
- Enterprise: iManage and NetDocuments, the full REST API and MCP.

Expect a check on the plan's features before each connector is turned on, and before an API key or OAuth client is issued.

## Part 1: Outbound connectors

### 1.1 Connector abstraction
```csharp
public interface IDocumentProvider            // iManage, NetDocuments, SharePoint, GDrive
{
    Task<Page<ExternalDoc>> ListAsync(ConnectionId c, string folderId, string? cursor, CancellationToken ct);
    Task<ExternalDoc> GetMetadataAsync(ConnectionId c, string docId, CancellationToken ct);
    Task<Uri> GetOpenLinkAsync(ConnectionId c, string docId, CancellationToken ct); // deep link, no copy
    Task<Stream> OpenReadAsync(ConnectionId c, string docId, CancellationToken ct); // only when needed (AI/OCR)
}
public interface ICalendarProvider { Task<string> UpsertEventAsync(...); Task DeleteEventAsync(...); }
```
Look for one interface per capability with an adapter per vendor, plus a shared `HttpClient` pipeline (`IHttpClientFactory` and Polly or `Microsoft.Extensions.Http.Resilience`) for retries, timeouts and circuit breaking.

### 1.2 OAuth2 token lifecycle (the guide's main concern)
```
IntegrationConnection (TenantId, UserId? | firm-level, Provider, ExternalAccountId, Scopes,
                       AccessTokenEnc, RefreshTokenEnc, ExpiresAt, Status: Active|NeedsReauth|Revoked,
                       LastRefreshedAt, LastError)
```
- **Connecting:** authorization code + PKCE. The `state` parameter is bound to the user's session and tenant, which prevents CSRF and also stops a callback from attaching an account to the *wrong tenant*.
- **Storage:** tokens encrypted at rest (Key Vault-backed data protection or Always Encrypted). Never logged, and never returned by the API.
- **Refresh:** refresh shortly before expiry, under a **per-connection lock**. Many providers (Microsoft included, for some flows) *rotate* refresh tokens. If two workers refresh at once, one can save an old token and break the connection.
- **Revocation and expiry:** a `401` or `invalid_grant` response sets the connection to `NeedsReauth`, stops retrying, and **tells the user**. Calendar sync failing silently means a deadline missing from someone's Outlook.
- **Delegated vs application permissions:** acting *as the user* (delegated) honours the user's permissions in the DMS. App-only permissions (e.g. Graph application permissions across a whole tenant) are broader, and must be scoped and justified. It's the same zero-trust idea as the MCP auth rule.
- **Disconnect and offboarding:** revoke at the provider, delete tokens, and stop syncs. Check what happens when a user leaves the firm.

### 1.3 Linking documents without copying them (guide 3.2 item 4)
Legal files can be gigabytes, and the DMS stays the system of record (security, versions, ethical walls).
```
MatterDocumentLink (TenantId, MatterId, Provider, ExternalId, ExternalVersion, Name, Size, MimeType,
                    WebUrl, ETag/LastModified, LastSyncedAt, AccessCheckedAt)
```
- Store **references and metadata**, not bytes. Open them through a deep link or a short-lived streamed download.
- Content is fetched only for features that need it (AI summarization, OCR, indexing), it's streamed, and any derived artifacts (text chunks, embeddings) are tagged with tenant and matter. Re-index when the external version changes.
- **DMS permissions vs Clarra permissions:** a document linked to a matter may be ethically walled in iManage. Opening it should go through the user's *own* DMS token, so the DMS enforces its own rules. Be careful about the AI pipeline indexing content with a firm-level token and then showing it to users who can't see it in the DMS.
- **Exchange:** external co-counsel usually has no access to Firm A's iManage. Sharing a DMS document with them means a deliberate export or copy into Clarra storage with an audit entry, or a provider share link. It should never happen by accident.

### 1.4 Sync engines (calendar, folders)
- **Change tracking instead of polling everything:** Microsoft Graph delta queries and change notifications (subscriptions that **expire and must be renewed**); Google push channels with sync tokens; DMS-specific change APIs or polling with watermarks.
- **Clarra is the source of truth for deadlines.** Calendar sync is one-way (Clarra to calendar), or two-way with clear conflict rules. Deleting the Outlook event mustn't delete the court deadline (see `workflow-and-docketing-engine.md`).
- **Mapping table:** `ExternalEventMap(DeadlineId, Provider, ExternalEventId, ETag)`. It makes upserts idempotent and prevents duplicate invites on retries.
- **Time zones:** send events with an explicit IANA or Windows zone, never a floating local time.

### 1.5 Rate limits and resilience
- Respect `429` and `Retry-After`, with exponential backoff and jitter. Graph throttles per app and per tenant.
- Bulk work (initial sync of 10,000 documents) goes through background queues with **per-tenant and per-provider concurrency limits**, so one big firm can't starve everyone (the noisy-neighbour problem).
- Timeouts on every call; circuit breaker per provider; a provider outage shown on a status page, not as random errors.

## Part 2: Inbound surfaces

### 2.1 Public REST API (Enterprise)
- **Auth:** OAuth2 client credentials or authorization code for apps, or personal access tokens and API keys (stored **hashed**, scoped, with an expiry, and revocable). Every request resolves to a tenant and principal, and the normal global filters and matter authorization apply. The API is not a bypass.
- **Versioning** (`/v1/...` or a header), stable DTOs separate from EF entities, OpenAPI docs.
- **Pagination** (cursor-based for large sets), filtering, and field selection.
- **Rate limiting:** ASP.NET Core `RateLimiter` or API Management, per key and per tenant, returning `429` with `Retry-After`.
- **Idempotency keys** on POSTs (`Idempotency-Key` header), so client retries don't create duplicate timeslips.
- Possibly fronted by **Azure API Management** for keys, quotas and analytics. Ask.

### 2.2 Outbound webhooks (Clarra notifies other systems)
```
WebhookSubscription (TenantId, Url, Events[], SecretEnc, IsActive, FailureCount)
WebhookDelivery     (Id, SubscriptionId, EventId, Attempt, Status, ResponseCode, NextAttemptAt)
```
- Events come from the same **outbox and Service Bus** pipeline as workflows. Delivery is at least once, so include an `event id` that receivers can use to drop duplicates.
- **Signing:** an HMAC-SHA256 signature of `timestamp + body` in a header; receivers check it and reject old timestamps (replay protection).
- Retries with backoff, a dead-letter queue, disabling after N failures, and notifying the firm admin.
- **SSRF protection:** subscriber URLs must not resolve to private, link-local or metadata IP ranges (169.254.169.254, 10.x and others), and the IP check must happen *at request time* to defeat DNS rebinding. This is a real risk on Azure.
- **Payload minimization:** send ids and a small summary, not privileged content. Receivers fetch details through the authenticated API.

### 2.3 Inbound webhooks (providers notify Clarra)
- Verify every request: Graph `validationToken` handshake and `clientState`, Google channel tokens, provider signatures.
- **Resolve the tenant from the stored subscription id, never from the payload** (see `tenant-isolation-and-exchange.md`).
- Acknowledge quickly (`202`), put the work on a queue, and process idempotently. Notifications often arrive twice or out of order.

### 2.4 Zapier
- Usually built on the public API: OAuth2 auth, polling triggers (`GET` with `since` or a cursor) or REST-hook triggers (Zapier subscribes to a webhook), and actions mapped to POST endpoints.
- Custom fields have to be discoverable to Zapier as dynamic fields, through the same definitions endpoint (see `custom-fields-engine.md`).

### 2.5 MCP as an integration surface
The MCP server is effectively the newest client of the same API or services. It's subject to the same token-pass-through, tenant and rate-limit rules. It's covered in its own doc.

## Code review checklist
- [ ] Tokens and secrets encrypted, never logged or returned; API keys stored hashed.
- [ ] Refresh is locked per connection and handles rotating refresh tokens; `invalid_grant` sets NeedsReauth and notifies the user.
- [ ] OAuth `state` bound to user and tenant; PKCE used.
- [ ] Delegated permissions preferred; any app-wide permission is justified and limited.
- [ ] DMS content is linked, not copied; derived AI data is tagged with tenant and matter and respects DMS permissions.
- [ ] External calls go through the resilience pipeline (timeouts, `429`/`Retry-After`, circuit breaker).
- [ ] Bulk sync is queued with per-tenant and per-provider concurrency limits.
- [ ] Calendar and webhook sends are idempotent through mapping tables or event ids.
- [ ] Inbound webhooks are verified, and the tenant is resolved from the stored subscription.
- [ ] Outbound webhooks are HMAC-signed with a timestamp, and protected against SSRF and DNS rebinding.
- [ ] Graph subscriptions are renewed before they expire.
- [ ] Public API requests go through the normal tenant filters and matter authorization; POSTs support idempotency keys.

## Questions for Day 1
1. Where do connector adapters live, and is there a shared resilience/HTTP pipeline? Polly, or the newer `Microsoft.Extensions.Http.Resilience`?
2. How are OAuth tokens stored and refreshed (Key Vault, data protection, a background refresher)? Are connections per user, per firm, or both?
3. Does the iManage/NetDocuments integration use each user's own token, or a firm-level service account? How are DMS ethical walls respected by AI indexing?
4. Is calendar sync one-way or two-way? How are Graph subscriptions renewed?
5. Is Azure API Management in front of the public API? How are API keys issued and scoped?
6. How are outbound webhooks signed and retried? Is there SSRF protection on subscriber URLs?
7. Which integrations cause the most support tickets today?
