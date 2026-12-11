import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import {
  env,
  internalAction,
  internalMutation,
  internalQuery,
  type MutationCtx,
} from "./_generated/server";
import { daysBetween, todayUtc } from "./lib/dates";
import { SIGNATURE_HEADER, TIMESTAMP_HEADER, signBody } from "./lib/signing";

const MAX_ATTEMPTS = 5;
const REQUEST_TIMEOUT_MS = 10_000;
const STUCK_AFTER_MS = 10 * 60_000;

const eventStatus = v.union(
  v.literal("pending"),
  v.literal("sent"),
  v.literal("failed"),
  v.literal("skipped"),
);

export type LoanEvent = Doc<"loans">["status"] | "listing_removed";

// Call from the mutation that changes the loan, so nothing is sent if it rolls back.
export async function enqueueLoanEvent(ctx: MutationCtx, loanId: Id<"loans">, event: LoanEvent) {
  // each status happens once per loan, so this key is stable across retries
  const idempotencyKey = `loan:${loanId}:${event}`;
  const existing = await ctx.db
    .query("automationEvents")
    .withIndex("by_key", (q) => q.eq("idempotencyKey", idempotencyKey))
    .unique();
  if (existing) return existing._id;
  const eventId = await ctx.db.insert("automationEvents", {
    loanId,
    kind: "loan_event",
    event,
    idempotencyKey,
    status: "pending",
    attempts: 0,
    updatedAt: Date.now(),
  });
  await ctx.scheduler.runAfter(0, internal.automation.deliverLoanEvent, { eventId });
  return eventId;
}

export const loanEventPayload = internalQuery({
  args: { eventId: v.id("automationEvents") },
  handler: async (ctx, { eventId }) => {
    const ev = await ctx.db.get(eventId);
    if (!ev || ev.kind !== "loan_event") return null;
    const loan = await ctx.db.get(ev.loanId);
    if (!loan) return null;
    const tool = await ctx.db.get(loan.toolId);
    const recipientId =
      ev.event === "requested" || ev.event === "cancelled" ? loan.lenderId : loan.borrowerId;
    const recipient = await ctx.db.get(recipientId);
    return {
      attempts: ev.attempts,
      status: ev.status,
      // only what the message needs: who gets it, which tool, which dates
      payload: {
        type: "loan.status_changed",
        idempotencyKey: ev.idempotencyKey,
        loanId: loan._id,
        status: ev.event,
        tool: { name: tool?.name ?? "a tool" },
        dates: { start: loan.startDate, end: loan.endDate },
        recipient: { name: recipient?.name ?? "Neighbor", email: recipient?.email ?? null },
      },
    };
  },
});

export const markEvent = internalMutation({
  args: {
    eventId: v.id("automationEvents"),
    status: eventStatus,
    attempts: v.number(),
    channel: v.optional(v.string()),
    detail: v.optional(v.string()),
  },
  handler: async (ctx, { eventId, ...patch }) => {
    await ctx.db.patch(eventId, { ...patch, updatedAt: Date.now() });
  },
});

async function post(url: string, body: string) {
  const { timestamp, signature } = await signBody(env.CONVEX_TO_N8N_SECRET, body);
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        [TIMESTAMP_HEADER]: timestamp,
        [SIGNATURE_HEADER]: signature,
      },
      body,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    return res.ok ? null : `n8n responded ${res.status}`;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

export const deliverLoanEvent = internalAction({
  args: { eventId: v.id("automationEvents") },
  handler: async (ctx, { eventId }) => {
    const data = await ctx.runQuery(internal.automation.loanEventPayload, { eventId });
    if (!data || data.status === "sent" || data.status === "skipped") return;
    const attempts = data.attempts + 1;

    const url = env.N8N_LOAN_EVENTS_WEBHOOK_URL;
    if (!url) {
      await ctx.runMutation(internal.automation.markEvent, {
        eventId,
        status: "skipped",
        attempts,
        detail: "N8N_LOAN_EVENTS_WEBHOOK_URL not set",
      });
      return;
    }

    const error = await post(url, JSON.stringify(data.payload));
    if (!error) {
      await ctx.runMutation(internal.automation.markEvent, {
        eventId,
        status: "sent",
        attempts,
        channel: "n8n",
      });
      return;
    }
    const giveUp = attempts >= MAX_ATTEMPTS;
    await ctx.runMutation(internal.automation.markEvent, {
      eventId,
      status: giveUp ? "failed" : "pending",
      attempts,
      detail: error.slice(0, 300),
    });
    if (giveUp) {
      console.error(`loan event ${data.payload.idempotencyKey} failed after ${attempts} attempts: ${error}`);
      return;
    }
    // 30s, 1m, 2m, 4m
    await ctx.scheduler.runAfter(30_000 * 2 ** (attempts - 1), internal.automation.deliverLoanEvent, {
      eventId,
    });
  },
});

// Cron safety net: a scheduled action that crashed mid-way leaves its event "pending".
export const requeueStuckEvents = internalMutation({
  args: {},
  handler: async (ctx) => {
    const stuck = await ctx.db
      .query("automationEvents")
      .withIndex("by_kind_status", (q) =>
        q.eq("kind", "loan_event").eq("status", "pending").lt("updatedAt", Date.now() - STUCK_AFTER_MS),
      )
      .take(50);
    for (const ev of stuck) {
      await ctx.db.patch(ev._id, { updatedAt: Date.now() });
      await ctx.scheduler.runAfter(0, internal.automation.deliverLoanEvent, { eventId: ev._id });
    }
    return stuck.length;
  },
});

export function reminderKey(loanId: Id<"loans">, date: string) {
  return `reminder:${loanId}:${date}`;
}

export const overdueLoans = internalQuery({
  args: { asOf: v.optional(v.string()) },
  handler: async (ctx, { asOf }) => {
    const today = asOf ?? todayUtc();
    const loans = await ctx.db
      .query("loans")
      .withIndex("by_status_end", (q) => q.eq("status", "approved").lt("endDate", today))
      .take(500);
    const out = [];
    for (const loan of loans) {
      const idempotencyKey = reminderKey(loan._id, today);
      const done = await ctx.db
        .query("automationEvents")
        .withIndex("by_key", (q) => q.eq("idempotencyKey", idempotencyKey))
        .unique();
      if (done?.status === "sent") continue;
      const [borrower, tool] = await Promise.all([
        ctx.db.get(loan.borrowerId),
        ctx.db.get(loan.toolId),
      ]);
      out.push({
        loanId: loan._id,
        idempotencyKey,
        tool: { name: tool?.name ?? "a tool" },
        dueDate: loan.endDate,
        daysOverdue: daysBetween(loan.endDate, today),
        borrower: { name: borrower?.name ?? "Neighbor", email: borrower?.email ?? null },
      });
    }
    return { asOf: today, loans: out };
  },
});

// Write-back from n8n. Same key = same row, so retries don't add reminders.
export const recordReminder = internalMutation({
  args: {
    loanId: v.string(),
    idempotencyKey: v.string(),
    status: v.union(v.literal("sent"), v.literal("failed")),
    channel: v.optional(v.string()),
    detail: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const loanId = ctx.db.normalizeId("loans", args.loanId);
    if (!loanId || !(await ctx.db.get(loanId))) return { ok: false as const, error: "unknown loan" };
    if (!args.idempotencyKey.startsWith(`reminder:${loanId}:`)) {
      return { ok: false as const, error: "idempotencyKey does not match loan" };
    }
    const existing = await ctx.db
      .query("automationEvents")
      .withIndex("by_key", (q) => q.eq("idempotencyKey", args.idempotencyKey))
      .unique();
    const fields = {
      status: args.status,
      channel: args.channel?.slice(0, 40),
      detail: args.detail?.slice(0, 300),
      updatedAt: Date.now(),
    };
    if (existing) {
      // a late retry must not turn "sent" into "failed"
      if (existing.status === "sent") return { ok: true as const, duplicate: true };
      await ctx.db.patch(existing._id, { ...fields, attempts: existing.attempts + 1 });
      return { ok: true as const, duplicate: false };
    }
    await ctx.db.insert("automationEvents", {
      loanId,
      kind: "overdue_reminder",
      event: "overdue",
      idempotencyKey: args.idempotencyKey,
      attempts: 1,
      ...fields,
    });
    return { ok: true as const, duplicate: false };
  },
});
