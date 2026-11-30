# Finding Clarra's AI Libraries & Tools

> **Status:** not yet known. The Clarra code is private and isn't in this repo, and clarra.com couldn't be reached from the cloud session (the host didn't resolve).
> Below: how to find the real list on Day 1, and what each *likely* candidate is and how it works.

## 1. Where to look once you have repo access
| Source | What it tells you | Command / location |
|---|---|---|
| .NET package references | Exact libraries + versions | `grep -rhoE 'PackageReference Include="[^"]+" Version="[^"]+"' --include=*.csproj --include=Directory.Packages.props . \| sort -u` |
| Central package file | All versions in one place | `Directory.Packages.props` |
| Angular / Node packages | Frontend or TypeScript MCP gateway libraries | `package.json` → `dependencies` |
| Python services (if any) | Separate AI and ML workers | `requirements.txt`, `pyproject.toml` |
| Config | Which models and endpoints are called | `appsettings*.json` keys like `AzureOpenAI:Endpoint`, `Deployment`, `SearchEndpoint` (values in Key Vault) |
| Startup wiring | How they're plugged in | `Program.cs` / `*ServiceCollectionExtensions.cs`: `AddAzureOpenAIClient`, `AddKernel`, `AddChatClient`, `AddMcpServer` |
| Infrastructure as code | Which Azure AI resources exist | `*.bicep`, `*.tf`, ARM templates: `Microsoft.CognitiveServices/accounts` (kind `OpenAI`, `FormRecognizer`), `Microsoft.Search/searchServices` |
| Azure Portal | Model deployments and versions | Azure OpenAI / AI Foundry → Deployments (model name, version, region, quota) |
| App Insights | What's actually called at runtime | Dependencies view: calls to `*.openai.azure.com`, `*.search.windows.net` |
| Prompts | Prompt templates and versions | Search for `.prompty`, `.yaml`, `skprompt.txt`, or `"You are"` strings |
| Supply-chain report | Full dependency tree | `dotnet list package --include-transitive`, `npm ls --all`, or a GitHub dependency graph or SBOM |

Quick grep for AI-related packages:
```bash
grep -rniE 'OpenAI|SemanticKernel|Extensions\.AI|ModelContextProtocol|Azure\.Search|DocumentIntelligence|FormRecognizer|Tiktoken|Pinecone|Qdrant|Pgvector|LangChain|Polly' \
  --include=*.csproj --include=*.props --include=package.json --include=*.bicep --include=*.tf .
```

## 2. The likely candidates and how they work
| Library or service | Layer | What it is & how it works |
|---|---|---|
| **Azure OpenAI Service** | Model hosting | Microsoft-hosted OpenAI models (GPT-4o / 4.1 / o-series, embeddings) in your own Azure resource. You create a *deployment* (model + version + quota), then call `https://<res>.openai.azure.com` with Entra ID or a key. Data stays in that region and isn't used for training. |
| **`Azure.AI.OpenAI`** (.NET SDK) | Client | A thin client on top of the official `OpenAI` .NET library. `AzureOpenAIClient` → `GetChatClient(deployment)` → `CompleteChatAsync(messages, options)`. Supports tool/function calling, **structured outputs** (`ChatResponseFormat.CreateJsonSchemaFormat`), streaming and embeddings. |
| **`Microsoft.Extensions.AI`** | Abstraction | Standard .NET interfaces `IChatClient` and `IEmbeddingGenerator`, with middleware-style pipelines (`.UseFunctionInvocation().UseOpenTelemetry().UseDistributedCache()`). It lets code switch models or providers and add logging and caching without rewrites. Built the way ASP.NET middleware is. |
| **Semantic Kernel** | Orchestration | Microsoft's agent and orchestration SDK. A `Kernel` holds AI services and **plugins** (C# methods marked `[KernelFunction]`), handles automatic function calling, prompt templates, memory and vector-store connectors, and agents. Newer versions sit on top of `Microsoft.Extensions.AI`, and can import or export MCP tools. |
| **`ModelContextProtocol` / `.AspNetCore`** (csharp-sdk) | MCP server | `AddMcpServer().WithHttpTransport().WithToolsFromAssembly()`. Classes with `[McpServerToolType]`, methods with `[McpServerTool]` and `[Description]`. The SDK builds the JSON Schema from the C# parameters, handles JSON-RPC, and serves Streamable HTTP through `MapMcp()`. |
| **`@modelcontextprotocol/sdk`** (TypeScript) | MCP gateway alternative | What `mcp-sandbox/` uses. It's relevant only if Clarra runs a Node gateway. |
| **Azure AI Document Intelligence** | Parsing / OCR | Turns PDFs and scans into text, layout, tables and **page numbers** (needed for citations). Asynchronous analyze calls with models such as `prebuilt-read` and `prebuilt-layout`. |
| **Azure AI Search** | Vector + keyword search | An index with text fields, vector fields and **filterable security fields** (`tenantId`, `matterId`). Hybrid search (BM25 + vector + semantic reranker). The filters are where security trimming happens. Alternatives: SQL Server or Azure SQL native vector types, Cosmos DB vector search, Qdrant, pgvector. |
| **Tokenizers** (`Microsoft.ML.Tokenizers`, Tiktoken) | Chunking / budgeting | Count tokens to size chunks and stay inside context limits. |
| **Polly / `Microsoft.Extensions.Http.Resilience`** | Reliability | Retry on 429 rate limits, timeouts, and circuit breakers around model calls. |
| **OpenTelemetry + App Insights** | Observability | Traces of prompts, tokens, latency and cost (content should be redacted). |
| **Prompty / evaluation SDKs** (Azure AI Foundry evaluations) | Prompt management / evals | Versioned prompt files and grading of groundedness and relevance. |

## 3. How they usually fit together (expected, to confirm)
```
Angular UI / MCP client
  → ASP.NET Core API / MCP server (ModelContextProtocol.AspNetCore)
     → domain services (tenant filters, authorization)
        → IChatClient (Microsoft.Extensions.AI) or Semantic Kernel
             → Azure.AI.OpenAI → Azure OpenAI deployment
        → ingestion worker: Blob/DMS → Document Intelligence → chunk (tokenizer) → embeddings → Azure AI Search
```

## 4. Questions for Day 1
1. Which of these packages are in the solution, and which versions? (Run the grep above.)
2. Semantic Kernel, `Microsoft.Extensions.AI`, or the SDK used directly?
3. Which model deployments (names, versions, regions), and are any non-Azure models used?
4. Which vector store? Where is ingestion run (Functions, Container Apps, a background worker)?
5. Is the MCP server built with csharp-sdk or a TypeScript gateway?
6. Where are prompts stored and versioned, and is there an eval pipeline?
