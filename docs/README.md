# Onboarding Docs Index

The real Clarra code is private and isn't in this repo. Each doc separates what was checked against the `mcp-sandbox/` code from the expected Clarra design, and ends with questions to confirm on Day 1.

| # | Doc | Covers |
|---|---|---|
| 0 | [Onboarding guide v2](clarra_nuclieos_onboarding_guide_v2.txt) | The source guide (company, domain, tiers, architecture) |
| 1 | [Study notes](study-notes.md) | Each pattern mapped to sandbox code and .NET, a C# sketch, the reading order |
| 2 | [Authentication](authentication.md) | JWT and Entra ID, tenant resolution, MCP OAuth 2.1 pass-through |
| 3 | [Tenant isolation & Exchange](tenant-isolation-and-exchange.md) | Global query filters, cross-firm sharing, leaks outside the database |
| 4 | [Custom fields engine](custom-fields-engine.md) | Definitions vs values, dynamic Angular forms, JSON query performance |
| 5 | [Workflow & docketing](workflow-and-docketing-engine.md) | Outbox and queues, idempotency, court-day math, closed-loop verification |
| 6 | [Integrations](integrations-subsystem.md) | OAuth token lifecycle, DMS linking, sync, public API, webhooks, Zapier |
| 7 | [AI & MCP layer](ai-and-mcp-layer.md) | Tool design, human-in-the-loop, security-trimmed RAG with citations, prompt injection |
| 8 | [AI stack discovery](ai-stack-discovery.md) | How to find which AI libraries Clarra uses; what each candidate is and how it works |
| 9 | [Timekeeping, billing & lodestar](timekeeping-billing-lodestar.md) | Time capture, UTBMS/LEDES, rates, invoices, lodestar, recoveries and liens, analytics |

**Zapier, in one line:** a no-code automation service where users connect apps with "when X happens in app A, do Y in app B" rules (Zaps). For Clarra it's just another client of the public API.
