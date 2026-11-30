# No-Code Custom Fields (Dynamic Schema) Engine

> **What this document is based on:** the real Clarra code is private and isn't in this repo.
> The sandbox barely models this subsystem (Part A). Most of this document (Part B) is the expected design,
> based on the onboarding guide (sections 2.3, 3.2 item 2, 4.1 and 5.3) plus standard .NET, SQL Server and Angular patterns.
> Confirm it on Day 1.

## The problem
Every firm wants matters shaped differently. A mass-tort firm tracks *implant lot number* and *date of surgery* for each plaintiff. An insurance defense team tracks *claim number* and *adjuster*. Clarra lets firm admins add **custom matter types, fields, layouts and validation rules without a code change or deploy**. The engine has to:
1. **Store** values for fields the code has never heard of.
2. **Render** forms and grids for them in Angular.
3. **Validate** them in the same way on the client and on the server.
4. **Query** them (filter, sort, report) on grids with 10,000+ rows without slowing down.
5. Keep each firm's definitions isolated, and respect field-level permissions and plan tiers.

## Part A: The sandbox
`Matter.customFields: Record<string, unknown>` (`mcp-sandbox/src/domain.ts`), with one value: `{ plaintiffCount: 2140 }` on M-1.
That's all there is. There are no definitions, no validation and no querying. It only shows the **storage** idea: a schemaless bag of values next to fixed columns. Everything below is design, not something verified in code.

## Part B: The expected design

### 1. Two halves: definitions (metadata) and values (data)
```
CustomFieldDefinition  (per tenant)
  Id, TenantId, EntityType (Matter|Contact|...), MatterTypeId?   -- scope
  Key ("implant_lot"), Label, DataType, IsRequired, Order
  ValidationJson  { regex, min, max, maxLength }
  OptionsJson     [ {value,label} ]        -- select / multi-select
  LookupTarget?   (Contact|User|...)       -- lookup fields
  VisibilityJson  { roles, exchangeVisible, showIf:{field,op,value} }
  IsArchived                               -- never hard-delete; old values remain

MatterType / Layout (per tenant)
  sections → ordered field keys, columns, tabs
```
**Data types** from the guide: text, date, currency, multi-select, lookup. Expect number, boolean and long text too.
**Lifecycle rule:** you can't simply change a field's type or delete it once values exist. Look for archive and migration logic.

### 2. Value storage: three common options
| Strategy | Shape | Strength | Weakness |
|---|---|---|---|
| **JSON column** (guide says Clarra uses this) | `Matter.CustomFieldsJson nvarchar(max)` with `{"implant_lot":"A12", ...}` | One row read, easy saves, flexible | Filtering and sorting need indexing work (below) |
| EAV table | `CustomFieldValue(EntityId, FieldId, ValueText, ValueNumber, ValueDate)` | Typed, indexable per column | Joins and pivots everywhere; N+1 risk |
| Hybrid | JSON for storage + a projected EAV or index table for hot fields | Best of both | Two copies to keep in sync |

The guide says *"relational core + JSON columns for dynamic metadata"*, so assume a JSON column, perhaps alongside a hybrid. Check which one is used.

**Typing rules worth checking in the JSON:**
- Dates stored as ISO strings. A plain date (`"2026-03-01"`) has no time zone, which is different from a court deadline instant in UTC (see the time-zone bug in guide 5.2).
- Currency stored as `{ amount: "1234.50", currency: "USD" }` or as a decimal string. **Never as a float.**
- Lookups store **ids**, not display names, so renaming a contact doesn't break them.
- Multi-select stores option **values** (stable keys), not labels.

### 3. Rendering in Angular (metadata-driven Reactive Forms)
```ts
// GET /api/custom-fields?entity=Matter&matterType=MassTort  → FieldDef[] + layout
buildForm(defs: FieldDef[]): FormGroup {
  const g: Record<string, FormControl> = {};
  for (const d of defs) {
    const v: ValidatorFn[] = [];
    if (d.isRequired) v.push(Validators.required);
    if (d.validation?.regex) v.push(Validators.pattern(d.validation.regex));
    if (d.validation?.max != null) v.push(Validators.max(d.validation.max));
    g[d.key] = new FormControl(initialValue(d), v);
  }
  return new FormGroup(g);
}
```
- The template switches on `d.dataType` to choose the input component (datepicker, currency input, select, contact lookup with typeahead).
- `showIf` rules: subscribe to `valueChanges` and enable or disable controls. **Disabled controls are left out of `form.value`**, which is a classic source of bugs.
- Grids: column definitions are also generated from metadata. Expect virtual scrolling, plus server-side paging, sorting and filtering.
- Cache the definitions per tenant (and matter type) on the client, and invalidate when an admin edits the schema.

### 4. Validation on the server is the source of truth
- Load the tenant's definitions and validate the incoming JSON against them: types, required fields, regex, ranges, allowed option values, and whether lookup ids exist **and belong to the same tenant** (otherwise a lookup becomes a cross-tenant leak).
- Reject unknown keys, or strip them.
- A shared validator used by the API, CSV import, the REST API and the MCP tools keeps everyone consistent. Client-side validation only exists for usability.

### 5. Querying: where performance problems come from (guide 5.3)
A naive filter:
```sql
SELECT ... FROM Matters
WHERE TenantId = @t AND JSON_VALUE(CustomFieldsJson, '$.implant_lot') = @v   -- full scan
ORDER BY JSON_VALUE(CustomFieldsJson, '$.surgery_date')                    -- scan + sort
```
Ways to fix it:
| Technique | Notes |
|---|---|
| **Computed column + index** | `ALTER TABLE Matters ADD cf_implant_lot AS JSON_VALUE(CustomFieldsJson,'$.implant_lot'); CREATE INDEX ... (TenantId, cf_implant_lot)`. These are per field, so they can't be created for every tenant's every field. Use them for promoted hot fields. |
| **Projected index table** | `MatterFieldIndex(TenantId, FieldId, MatterId, ValueText, ValueNumber, ValueDate)`, indexed `(TenantId, FieldId, ValueX)`. Written when a matter is saved. Filtering becomes an indexed join. Likely in a high-volume system. |
| **Search engine** | Azure AI Search or Elastic, for full-text search and faceting over custom fields. |
| **Typed casts** | `JSON_VALUE` returns `nvarchar`. Sorting dates or numbers as strings is wrong unless they're cast (`TRY_CONVERT`). |

**The N+1 trap:** loading definitions or lookup display names one row at a time while building a grid. Load definitions once per request (cache them per tenant), and batch lookup resolution (`WHERE Id IN (...)`).

**EF Core:** `JSON_VALUE` is reachable through owned types with `ToJson()` (EF 7+), but only for *known* properties. Truly dynamic keys usually mean raw SQL or a custom `DbFunction`. That's exactly where **global query filters stop applying**, so check that every such query adds `TenantId` by hand (see `tenant-isolation-and-exchange.md`).

### 6. Isolation, permissions and tiers
- Definitions are tenant entities. Firm B never sees Firm A's field definitions.
- **Exchange:** a field can be marked internal-only. Guest DTOs must drop it on the server, including from the AI and MCP outputs.
- **Plan gating (guide 2.3):**
  - Free: no custom fields.
  - Essentials: custom *contact* fields and custom reporting.
  - Enterprise: full custom matter types and layouts.

  Expect a feature or limit check in the definition-editing endpoints, and decide what happens to existing fields after a downgrade.
- **Audit:** schema changes and value changes should both appear in the audit log. In litigation, "who changed the settlement amount" matters.

### 7. Effects on AI and MCP
- **MCP tool schemas are static, but custom fields are dynamic.** Options:
  - (a) A generic `customFields: object` parameter plus a `get_custom_field_definitions(matterType)` tool, so the LLM learns the keys at runtime.
  - (b) Build the JSON Schema per tenant at `tools/list`.

  Check which one Clarra uses. Either way, the server validates the result (section 4).
- Custom field labels and values give an LLM context. Send **labels**, not raw keys, and drop fields the user can't see.
- Workflow triggers (the next subsystem) often fire on custom field changes ("if `stage` becomes Discovery..."), so field keys must stay stable.

### Code review checklist
- [ ] Every custom field query includes `TenantId` (raw SQL and JSON queries skip the global filters).
- [ ] Filters and sorts on large grids use an index (computed column, index table or search), and numbers and dates are cast before comparing.
- [ ] Definitions are loaded once per request or cached per tenant, with no lookups per row.
- [ ] Server validation matches the definitions, including option values and lookup ids in the same tenant.
- [ ] Currency isn't stored as a float; plain dates and UTC instants aren't mixed up.
- [ ] Archived or deleted fields don't break existing data, reports or workflow rules.
- [ ] Internal-only fields are removed for Exchange guests, the REST API, MCP and AI prompts.
- [ ] Plan or feature checks guard the schema-editing endpoints.

## Questions for Day 1
1. Is it a JSON column, EAV, or a hybrid? Is there a projected index table or a search index for filtering?
2. Where do definitions live, and how are they cached (server and Angular)? How is the cache invalidated?
3. Is there one shared validator for the UI API, imports, the REST API and MCP?
4. How does the MCP server expose custom fields: a generic object, per-tenant schemas, or a definitions tool?
5. What happens when an admin changes a field's type or deletes a field that already has values?
6. Which grids have the worst query plans today, and are there known slow custom field reports?
