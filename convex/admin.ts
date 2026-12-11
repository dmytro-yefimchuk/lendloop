import { v } from "convex/values";
import { internal } from "./_generated/api";
import { mutation, query } from "./_generated/server";
import { fail, requireAdmin } from "./lib/access";

export const users = query({
  args: {},
  handler: async (ctx) => {
    await requireAdmin(ctx);
    const users = await ctx.db.query("users").take(500);
    return users.map((u) => ({
      _id: u._id,
      name: u.name,
      role: u.role,
      trustedLender: u.trustedLender,
    }));
  },
});

export const setTrustedLender = mutation({
  args: { userId: v.id("users"), trusted: v.boolean() },
  handler: async (ctx, { userId, trusted }) => {
    await requireAdmin(ctx);
    const user = await ctx.db.get(userId);
    if (!user) fail("NOT_FOUND", "User not found.");
    await ctx.db.patch(userId, { trustedLender: trusted });
  },
});

export const failedAutomations = query({
  args: {},
  handler: async (ctx) => {
    await requireAdmin(ctx);
    const failed = await ctx.db
      .query("automationEvents")
      .withIndex("by_kind_status", (q) => q.eq("kind", "loan_event").eq("status", "failed"))
      .order("desc")
      .take(50);
    const reminders = await ctx.db
      .query("automationEvents")
      .withIndex("by_kind_status", (q) => q.eq("kind", "overdue_reminder").eq("status", "failed"))
      .order("desc")
      .take(50);
    return [...failed, ...reminders].map((e) => ({
      _id: e._id,
      kind: e.kind,
      event: e.event,
      attempts: e.attempts,
      detail: e.detail ?? null,
      at: e.updatedAt,
    }));
  },
});

// Reminders are retried by the next n8n run, so only loan events can be retried here.
export const retryAutomation = mutation({
  args: { eventId: v.id("automationEvents") },
  handler: async (ctx, { eventId }) => {
    await requireAdmin(ctx);
    const ev = await ctx.db.get(eventId);
    if (!ev || ev.kind !== "loan_event" || ev.status !== "failed") {
      fail("CONFLICT", "Only failed notifications can be retried.");
    }
    await ctx.db.patch(eventId, { status: "pending", attempts: 0, updatedAt: Date.now() });
    await ctx.scheduler.runAfter(0, internal.automation.deliverLoanEvent, { eventId });
  },
});
