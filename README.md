# Clarra Onboarding Workspace

A personal place to work through the Clarra / Nuclieos onboarding guide (v2). It holds no proprietary code: the Clarra and Nuclieos repositories are private, and access comes through your work email.

## Contents
| Path | What it is |
|---|---|
| `mcp-sandbox/` | A sample MCP server (TypeScript SDK) that wraps a mock Clarra-like domain. This is checklist item 2. |
| `docs/study-notes.md` | Notes on the guide's patterns, with each one mapped to the .NET code you will see at work. |

## Run the sandbox
```bash
cd mcp-sandbox && npm install
npm test                                   # end-to-end MCP client checks as two users
CLARRA_USER_TOKEN=tok-alice npm start      # stdio server, for Claude Desktop / MCP Inspector
```
Claude Desktop config:
```json
{ "mcpServers": { "clarra-sandbox": { "command": "npx", "args": ["tsx", "/ABS/PATH/mcp-sandbox/src/server.ts"], "env": { "CLARRA_USER_TOKEN": "tok-alice" } } } }
```

## Checklist status
- [ ] 1. Free Clarra account walkthrough (needs a browser and your own signup)
- [~] 2. Sample MCP server. Built in TypeScript because the .NET SDK download was blocked in this environment. Next step: port it to `modelcontextprotocol/csharp-sdk` on your machine.
- [~] 3. Resource-based auth and global query filters. The concepts are modelled in `domain.ts`. Next step: read the ASP.NET Core docs.
- [ ] 4. Confirm GitHub/Azure DevOps, Azure Portal and Jira access with your lead on Day 1
