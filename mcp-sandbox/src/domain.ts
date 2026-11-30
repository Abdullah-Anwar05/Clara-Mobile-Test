// Mock Clarra-like domain layer. Stands in for the ASP.NET Core services.
// Every call takes a UserContext: this mirrors "zero-trust auth pass-through",
// where an MCP tool runs as the requesting user, never as a service account.

export type Permission = "Read" | "Write" | "BillingView";

export interface UserContext {
  userId: string;
  homeTenantId: string;
}

export interface Matter {
  id: string;
  tenantId: string;
  name: string;
  type: "MassTort" | "ClassAction" | "MDL" | "SingleCase";
  status: "Intake" | "Discovery" | "Trial" | "Settled";
  customFields: Record<string, unknown>; // no-code schema engine stand-in
}

export interface Deadline {
  id: string;
  matterId: string;
  title: string;
  dueUtc: string; // ISO 8601 with Z. Never a local DateTime.
  courtTimeZone: string; // IANA zone of the court, for display
  verified: boolean; // closed-loop docketing: needs explicit verification
}

export interface Timeslip {
  id: string;
  matterId: string;
  userId: string;
  hours: number; // 0.1 increments
  utbmsCode: string;
  narrative: string;
  rate: number; // hidden from external Exchange users
}

const users: Record<string, UserContext> = {
  "tok-alice": { userId: "alice", homeTenantId: "firmA" },
  "tok-bob": { userId: "bob", homeTenantId: "firmB" }, // co-counsel at Firm B
};

const matters: Matter[] = [
  { id: "M-1", tenantId: "firmA", name: "In re Hip Implant Litigation", type: "MassTort", status: "Discovery", customFields: { plaintiffCount: 2140 } },
  { id: "M-2", tenantId: "firmA", name: "Doe v. Acme Corp", type: "SingleCase", status: "Intake", customFields: {} },
  { id: "M-3", tenantId: "firmB", name: "Smith Class Action", type: "ClassAction", status: "Trial", customFields: {} },
];

// Clarra Exchange: Firm A shares M-1 with Bob (Firm B) for Read only.
const exchangeGrants: { matterId: string; userId: string; perms: Permission[] }[] = [
  { matterId: "M-1", userId: "bob", perms: ["Read"] },
];

const deadlines: Deadline[] = [
  { id: "D-1", matterId: "M-1", title: "Plaintiff fact sheets due", dueUtc: "2026-12-15T07:59:00Z", courtTimeZone: "America/Los_Angeles", verified: true },
  { id: "D-2", matterId: "M-1", title: "Expert disclosures", dueUtc: "2027-01-20T07:59:00Z", courtTimeZone: "America/Los_Angeles", verified: false },
  { id: "D-3", matterId: "M-3", title: "Pretrial motions", dueUtc: "2026-12-05T04:59:00Z", courtTimeZone: "America/New_York", verified: true },
];

const timeslips: Timeslip[] = [
  { id: "T-1", matterId: "M-1", userId: "alice", hours: 1.5, utbmsCode: "L310", narrative: "Reviewed plaintiff fact sheets", rate: 450 },
];

export function authenticate(token: string | undefined): UserContext {
  const u = token ? users[token] : undefined;
  if (!u) throw new Error("Unauthorized: invalid or missing user token");
  return u;
}

// Resource-based authorization (the IAuthorizationHandler equivalent).
export function permissionsFor(user: UserContext, matter: Matter): Permission[] {
  if (matter.tenantId === user.homeTenantId) return ["Read", "Write", "BillingView"];
  return exchangeGrants.find((g) => g.matterId === matter.id && g.userId === user.userId)?.perms ?? [];
}

function requireMatter(user: UserContext, matterId: string, perm: Permission): Matter {
  const m = matters.find((x) => x.id === matterId);
  // Same error for "missing" and "forbidden": don't leak existence across tenants.
  if (!m || !permissionsFor(user, m).includes(perm)) throw new Error(`Matter ${matterId} not found`);
  return m;
}

export function searchMatters(user: UserContext, q: { query?: string; status?: Matter["status"]; offset: number; limit: number }) {
  const visible = matters.filter((m) => permissionsFor(user, m).includes("Read"));
  const hits = visible.filter(
    (m) => (!q.query || m.name.toLowerCase().includes(q.query.toLowerCase())) && (!q.status || m.status === q.status),
  );
  return {
    total: hits.length,
    offset: q.offset,
    items: hits.slice(q.offset, q.offset + q.limit).map((m) => ({
      id: m.id, name: m.name, type: m.type, status: m.status,
      sharedViaExchange: m.tenantId !== user.homeTenantId,
    })),
  };
}

export function listUpcomingDeadlines(user: UserContext, matterId: string, nowUtc = new Date()) {
  requireMatter(user, matterId, "Read");
  return deadlines
    .filter((d) => d.matterId === matterId && new Date(d.dueUtc) >= nowUtc)
    .sort((a, b) => a.dueUtc.localeCompare(b.dueUtc))
    .map((d) => ({
      ...d,
      // Render in the court's zone, not the server's or viewer's.
      dueInCourtTime: new Date(d.dueUtc).toLocaleString("en-US", { timeZone: d.courtTimeZone, timeZoneName: "short" }),
    }));
}

export function getTimeslips(user: UserContext, matterId: string) {
  const m = requireMatter(user, matterId, "Read");
  const canSeeRates = permissionsFor(user, m).includes("BillingView");
  // Field-level visibility: strip rates for external co-counsel.
  return timeslips
    .filter((t) => t.matterId === matterId)
    .map(({ rate, ...rest }) => (canSeeRates ? { ...rest, rate } : rest));
}

export function createTimeslip(user: UserContext, input: Omit<Timeslip, "id" | "userId" | "rate">) {
  requireMatter(user, input.matterId, "Write");
  if (Math.round(input.hours * 10) !== input.hours * 10 || input.hours <= 0) {
    throw new Error("Hours must be positive and in 0.1 (6-minute) increments");
  }
  const t: Timeslip = { ...input, id: `T-${timeslips.length + 1}`, userId: user.userId, rate: 450 };
  timeslips.push(t);
  return { id: t.id, matterId: t.matterId, hours: t.hours, utbmsCode: t.utbmsCode };
}
