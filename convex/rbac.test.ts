import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import { todayUtc } from "./lib/dates";
import { SIGNATURE_HEADER, TIMESTAMP_HEADER, signBody } from "./lib/signing";
import schema from "./schema";
import { modules } from "./test.setup";

const N8N_SECRET = "test-n8n-to-convex";

afterEach(() => {
  vi.useRealTimers();
});

beforeEach(() => {
  process.env.N8N_TO_CONVEX_SECRET = N8N_SECRET;
  process.env.CONVEX_TO_N8N_SECRET = "test-convex-to-n8n";
  delete process.env.N8N_LOAN_EVENTS_WEBHOOK_URL;
});

function day(offset: number) {
  return todayUtc(Date.now() + offset * 86_400_000);
}

async function setup() {
  const t = convexTest(schema, modules);
  const as = (name: string) =>
    t.withIdentity({ subject: name, name, email: `${name}@example.test` });
  const alice = as("alice"); // lender
  const bob = as("bob"); // borrower
  const mallory = as("mallory"); // unrelated user
  const admin = as("admin");
  for (const u of [alice, bob, mallory, admin]) await u.mutation(api.users.store, {});
  await t.mutation(internal.users.setRole, { email: "admin@example.test", role: "admin" });
  const toolId = await alice.mutation(api.tools.create, {
    name: "Cordless drill",
    category: "power_tools",
    condition: "good",
    description: "18V, two batteries",
  });
  return { t, alice, bob, mallory, admin, toolId };
}

describe("public list", () => {
  test("shows name and category only, no owner details", async () => {
    const { t } = await setup();
    const rows = await t.query(api.tools.listPublic, {});
    expect(rows).toHaveLength(1);
    expect(Object.keys(rows[0]).sort()).toEqual(["_id", "category", "name"]);
  });

  test("signed-out users cannot use authenticated queries or mutations", async () => {
    const { t, toolId } = await setup();
    await expect(t.query(api.tools.list, {})).rejects.toThrow(/sign in/i);
    await expect(
      t.mutation(api.loans.request, { toolId, startDate: day(1), endDate: day(2) }),
    ).rejects.toThrow(/sign in/i);
  });
});

describe("listings", () => {
  test("users can edit and delete only their own listings", async () => {
    const { mallory, toolId } = await setup();
    await expect(
      mallory.mutation(api.tools.update, {
        toolId,
        name: "Mine now",
        category: "garden",
        condition: "worn",
        description: "",
      }),
    ).rejects.toThrow(/own listings/);
    await expect(mallory.mutation(api.tools.remove, { toolId })).rejects.toThrow(/own listings/);
  });

  test("admin can remove any listing", async () => {
    const { t, admin, toolId } = await setup();
    await admin.mutation(api.tools.remove, { toolId });
    expect(await t.query(api.tools.listPublic, {})).toHaveLength(0);
  });

  test("only admins can mark trusted lenders or see all loans", async () => {
    const { t, alice, mallory, admin } = await setup();
    const aliceId = (await alice.query(api.users.me, {}))!._id;
    await expect(
      mallory.mutation(api.admin.setTrustedLender, { userId: aliceId, trusted: true }),
    ).rejects.toThrow(/Admins only/);
    await expect(mallory.query(api.loans.all, {})).rejects.toThrow(/Admins only/);
    await admin.mutation(api.admin.setTrustedLender, { userId: aliceId, trusted: true });
    const aliceRow = await t.run((ctx) => ctx.db.get(aliceId));
    expect(aliceRow?.trustedLender).toBe(true);
  });

  test("role cannot be raised from the client", async () => {
    const { mallory } = await setup();
    await mallory.mutation(api.users.store, {});
    expect((await mallory.query(api.users.me, {}))?.role).toBe("user");
  });
});

describe("loans", () => {
  test("only the lender can approve, only the borrower can cancel", async () => {
    const { bob, alice, mallory, toolId } = await setup();
    const loanId = await bob.mutation(api.loans.request, {
      toolId,
      startDate: day(1),
      endDate: day(3),
    });
    await expect(
      mallory.mutation(api.loans.decide, { loanId, decision: "approve" }),
    ).rejects.toThrow(/Only the lender/);
    await expect(
      bob.mutation(api.loans.decide, { loanId, decision: "approve" }),
    ).rejects.toThrow(/Only the lender/);
    await expect(mallory.mutation(api.loans.cancel, { loanId })).rejects.toThrow(/Only the borrower/);
    await alice.mutation(api.loans.decide, { loanId, decision: "approve" });
    await expect(bob.mutation(api.loans.markReturned, { loanId })).rejects.toThrow(/Only the lender/);
    await alice.mutation(api.loans.markReturned, { loanId });
  });

  test("cannot borrow own tool, past dates, or overlapping approved dates", async () => {
    const { alice, bob, mallory, toolId } = await setup();
    await expect(
      alice.mutation(api.loans.request, { toolId, startDate: day(1), endDate: day(2) }),
    ).rejects.toThrow(/own tool/);
    await expect(
      bob.mutation(api.loans.request, { toolId, startDate: day(-2), endDate: day(1) }),
    ).rejects.toThrow(/past/);
    const loanId = await bob.mutation(api.loans.request, {
      toolId,
      startDate: day(1),
      endDate: day(4),
    });
    await alice.mutation(api.loans.decide, { loanId, decision: "approve" });
    await expect(
      mallory.mutation(api.loans.request, { toolId, startDate: day(3), endDate: day(5) }),
    ).rejects.toThrow(/already booked/);
  });

  test("each party sees only their own loans", async () => {
    const { bob, alice, mallory, toolId } = await setup();
    await bob.mutation(api.loans.request, { toolId, startDate: day(1), endDate: day(2) });
    expect(await bob.query(api.loans.myRequests, {})).toHaveLength(1);
    expect(await alice.query(api.loans.incoming, {})).toHaveLength(1);
    expect(await mallory.query(api.loans.myRequests, {})).toHaveLength(0);
    expect(await mallory.query(api.loans.incoming, {})).toHaveLength(0);
  });

  test("status changes queue one notification each, skipped without n8n", async () => {
    vi.useFakeTimers();
    const { t, bob, alice, toolId } = await setup();
    const loanId = await bob.mutation(api.loans.request, {
      toolId,
      startDate: day(1),
      endDate: day(2),
    });
    await alice.mutation(api.loans.decide, { loanId, decision: "approve" });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const events = await t.run((ctx) => ctx.db.query("automationEvents").collect());
    expect(events.map((e) => [e.event, e.status])).toEqual([
      ["requested", "skipped"],
      ["approved", "skipped"],
    ]);
    vi.useRealTimers();
  });
});

describe("booking rules", () => {
  test("a request whose dates have started can't be approved", async () => {
    vi.useFakeTimers();
    const { bob, alice, toolId } = await setup();
    const loanId = await bob.mutation(api.loans.request, { toolId, startDate: day(1), endDate: day(2) });
    vi.setSystemTime(Date.now() + 3 * 86_400_000);
    await expect(
      alice.mutation(api.loans.decide, { loanId, decision: "approve" }),
    ).rejects.toThrow(/already started/);
  });

  test("an overdue loan keeps the tool booked until it's returned", async () => {
    vi.useFakeTimers();
    const { bob, alice, mallory, toolId } = await setup();
    const loanId = await bob.mutation(api.loans.request, { toolId, startDate: day(0), endDate: day(1) });
    await alice.mutation(api.loans.decide, { loanId, decision: "approve" });
    vi.setSystemTime(Date.now() + 3 * 86_400_000);
    await expect(
      mallory.mutation(api.loans.request, { toolId, startDate: day(0), endDate: day(1) }),
    ).rejects.toThrow(/already booked/);
    await alice.mutation(api.loans.markReturned, { loanId });
    await mallory.mutation(api.loans.request, { toolId, startDate: day(0), endDate: day(1) });
  });

  test("approving a request declines the others for the same dates", async () => {
    const { t, bob, alice, mallory, toolId } = await setup();
    const first = await bob.mutation(api.loans.request, { toolId, startDate: day(1), endDate: day(3) });
    const second = await mallory.mutation(api.loans.request, { toolId, startDate: day(2), endDate: day(4) });
    await alice.mutation(api.loans.decide, { loanId: first, decision: "approve" });
    const other = await t.run((ctx) => ctx.db.get(second));
    expect(other?.status).toBe("declined");
  });

  test("removing a listing cancels future bookings", async () => {
    const { t, bob, alice, toolId } = await setup();
    const loanId = await bob.mutation(api.loans.request, { toolId, startDate: day(5), endDate: day(6) });
    await alice.mutation(api.loans.decide, { loanId, decision: "approve" });
    await alice.mutation(api.tools.remove, { toolId });
    const loan = await t.run((ctx) => ctx.db.get(loanId));
    expect(loan?.status).toBe("cancelled");
  });
});

describe("n8n -> Convex HTTP endpoints", () => {
  // loan for today+tomorrow, then the clock moves 3 days ahead
  async function overdueLoan() {
    vi.useFakeTimers();
    const ctx = await setup();
    const loanId = await ctx.bob.mutation(api.loans.request, {
      toolId: ctx.toolId,
      startDate: day(0),
      endDate: day(1),
    });
    await ctx.alice.mutation(api.loans.decide, { loanId, decision: "approve" });
    vi.setSystemTime(Date.now() + 3 * 86_400_000);
    return { ...ctx, loanId };
  }

  async function signedPost(
    t: Awaited<ReturnType<typeof setup>>["t"],
    path: string,
    payload: unknown,
    secret = N8N_SECRET,
  ) {
    const body = JSON.stringify(payload);
    const { timestamp, signature } = await signBody(secret, body);
    return t.fetch(path, {
      method: "POST",
      headers: { [TIMESTAMP_HEADER]: timestamp, [SIGNATURE_HEADER]: signature },
      body,
    });
  }

  test("rejects unsigned or wrongly signed requests", async () => {
    const { t } = await setup();
    const unsigned = await t.fetch("/automation/overdue-loans", { method: "POST", body: "{}" });
    expect(unsigned.status).toBe(401);
    const wrong = await signedPost(t, "/automation/overdue-loans", {}, "wrong-secret");
    expect(wrong.status).toBe(401);
  });

  test("rejects stale timestamps (replay window)", async () => {
    const { t } = await setup();
    const body = "{}";
    const { timestamp, signature } = await signBody(N8N_SECRET, body, Date.now() - 10 * 60_000);
    const res = await t.fetch("/automation/overdue-loans", {
      method: "POST",
      headers: { [TIMESTAMP_HEADER]: timestamp, [SIGNATURE_HEADER]: signature },
      body,
    });
    expect(res.status).toBe(401);
  });

  test("returns overdue loans with only the fields a reminder needs", async () => {
    const { t, loanId } = await overdueLoan();
    const res = await signedPost(t, "/automation/overdue-loans", {});
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.loans).toHaveLength(1);
    expect(data.loans[0]).toMatchObject({
      loanId,
      daysOverdue: 2,
      tool: { name: "Cordless drill" },
      borrower: { name: "bob", email: "bob@example.test" },
    });
    expect(JSON.stringify(data)).not.toContain("alice");
  });

  test("reminder write-back is idempotent and hides the loan for the day", async () => {
    const { t, loanId } = await overdueLoan();
    const asOf = day(0);
    const first = await (await signedPost(t, "/automation/overdue-loans", { asOf })).json();
    const { idempotencyKey } = first.loans[0];
    const write = { loanId, idempotencyKey, status: "sent", channel: "log" };
    expect((await signedPost(t, "/automation/reminders", write)).status).toBe(200);
    const again = await (await signedPost(t, "/automation/reminders", write)).json();
    expect(again).toMatchObject({ ok: true, duplicate: true });
    const reminders = await t.run((ctx) =>
      ctx.db
        .query("automationEvents")
        .withIndex("by_key", (q) => q.eq("idempotencyKey", idempotencyKey))
        .collect(),
    );
    expect(reminders).toHaveLength(1);
    const second = await (await signedPost(t, "/automation/overdue-loans", { asOf })).json();
    expect(second.loans).toHaveLength(0);
  });

  test("rejects a write-back for a loan that doesn't exist", async () => {
    const { t, loanId } = await overdueLoan();
    await t.run((ctx) => ctx.db.delete(loanId));
    const res = await signedPost(t, "/automation/reminders", {
      loanId,
      idempotencyKey: `reminder:${loanId}:2026-01-01`,
      status: "sent",
    });
    expect(res.status).toBe(422);
  });

  test("rejects a future asOf date", async () => {
    const { t } = await setup();
    const res = await signedPost(t, "/automation/overdue-loans", { asOf: day(5) });
    expect(res.status).toBe(400);
  });

  test("rejects a write-back whose key belongs to another loan", async () => {
    const { t, loanId } = await overdueLoan();
    const res = await signedPost(t, "/automation/reminders", {
      loanId,
      idempotencyKey: "reminder:someOtherLoan:2026-01-01",
      status: "sent",
    });
    expect(res.status).toBe(422);
  });
});
