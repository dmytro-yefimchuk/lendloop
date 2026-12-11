import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { enqueueLoanEvent } from "./automation";
import { fail, requireAdmin, requireViewer } from "./lib/access";
import { blockedRange, daysBetween, isIsoDate, rangesOverlap, todayUtc } from "./lib/dates";

const MAX_LOAN_DAYS = 30;

async function getLoan(ctx: QueryCtx, loanId: Id<"loans">) {
  const loan = await ctx.db.get(loanId);
  if (!loan) fail("NOT_FOUND", "Loan not found.");
  return loan;
}

async function loansWithStatus(ctx: QueryCtx, toolId: Id<"tools">, status: Doc<"loans">["status"]) {
  return await ctx.db
    .query("loans")
    .withIndex("by_tool_status", (q) => q.eq("toolId", toolId).eq("status", status))
    .collect();
}

async function isBooked(
  ctx: QueryCtx,
  toolId: Id<"tools">,
  range: { startDate: string; endDate: string },
  exclude?: Id<"loans">,
) {
  const today = todayUtc();
  const approved = await loansWithStatus(ctx, toolId, "approved");
  return approved.some((l) => l._id !== exclude && rangesOverlap(blockedRange(l, today), range));
}

async function present(ctx: QueryCtx, loan: Doc<"loans">) {
  const [tool, lender, borrower, events] = await Promise.all([
    ctx.db.get(loan.toolId),
    ctx.db.get(loan.lenderId),
    ctx.db.get(loan.borrowerId),
    ctx.db
      .query("automationEvents")
      .withIndex("by_loan", (q) => q.eq("loanId", loan._id))
      .collect(),
  ]);
  const activity = events
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, 3)
    .map((e) => ({
      kind: e.kind,
      event: e.event,
      status: e.status,
      at: e.updatedAt,
      channel: e.channel ?? null,
    }));
  return {
    _id: loan._id,
    toolName: tool?.name ?? "Removed tool",
    lenderName: lender?.name ?? "Unknown",
    borrowerName: borrower?.name ?? "Unknown",
    startDate: loan.startDate,
    endDate: loan.endDate,
    status: loan.status,
    overdue: loan.status === "approved" && loan.endDate < todayUtc(),
    activity,
  };
}

async function setStatus(
  ctx: MutationCtx,
  loanId: Id<"loans">,
  status: "approved" | "declined" | "cancelled",
) {
  await ctx.db.patch(loanId, { status, decidedAt: Date.now() });
  await enqueueLoanEvent(ctx, loanId, status);
}

export const request = mutation({
  args: { toolId: v.id("tools"), startDate: v.string(), endDate: v.string() },
  handler: async (ctx, { toolId, startDate, endDate }) => {
    const viewer = await requireViewer(ctx);
    const tool = await ctx.db.get(toolId);
    if (!tool || tool.removedAt !== undefined) fail("NOT_FOUND", "Tool not found.");
    if (tool.ownerId === viewer._id) fail("INVALID", "You can't borrow your own tool.");
    if (!isIsoDate(startDate) || !isIsoDate(endDate)) fail("INVALID", "Dates must be YYYY-MM-DD.");
    if (startDate < todayUtc()) fail("INVALID", "Start date is in the past.");
    if (endDate < startDate) fail("INVALID", "End date is before start date.");
    if (daysBetween(startDate, endDate) + 1 > MAX_LOAN_DAYS) {
      fail("INVALID", `Loans can be at most ${MAX_LOAN_DAYS} days.`);
    }

    const range = { startDate, endDate };
    if (await isBooked(ctx, toolId, range)) {
      fail("CONFLICT", "The tool is already booked for those dates.");
    }
    const pending = await loansWithStatus(ctx, toolId, "requested");
    if (pending.some((l) => l.borrowerId === viewer._id && rangesOverlap(l, range))) {
      fail("CONFLICT", "You already have a pending request for those dates.");
    }

    const loanId = await ctx.db.insert("loans", {
      toolId,
      lenderId: tool.ownerId,
      borrowerId: viewer._id,
      startDate,
      endDate,
      status: "requested",
    });
    await enqueueLoanEvent(ctx, loanId, "requested");
    return loanId;
  },
});

export const decide = mutation({
  args: {
    loanId: v.id("loans"),
    decision: v.union(v.literal("approve"), v.literal("decline")),
  },
  handler: async (ctx, { loanId, decision }) => {
    const viewer = await requireViewer(ctx);
    const loan = await getLoan(ctx, loanId);
    if (loan.lenderId !== viewer._id) fail("FORBIDDEN", "Only the lender can decide.");
    if (loan.status !== "requested") fail("CONFLICT", `Request is already ${loan.status}.`);

    if (decision === "decline") {
      await setStatus(ctx, loanId, "declined");
      return;
    }
    if (loan.startDate < todayUtc()) {
      fail("CONFLICT", "The requested dates have already started. Ask for new dates.");
    }
    if (await isBooked(ctx, loan.toolId, loan, loanId)) {
      fail("CONFLICT", "Another approved loan overlaps these dates.");
    }
    await setStatus(ctx, loanId, "approved");

    // other requests for the same dates can't be approved anymore
    const others = await loansWithStatus(ctx, loan.toolId, "requested");
    for (const other of others) {
      if (other._id !== loanId && rangesOverlap(other, loan)) {
        await setStatus(ctx, other._id, "declined");
      }
    }
  },
});

export const cancel = mutation({
  args: { loanId: v.id("loans") },
  handler: async (ctx, { loanId }) => {
    const viewer = await requireViewer(ctx);
    const loan = await getLoan(ctx, loanId);
    if (loan.borrowerId !== viewer._id) fail("FORBIDDEN", "Only the borrower can cancel.");
    if (loan.status !== "requested") fail("CONFLICT", `Request is already ${loan.status}.`);
    await setStatus(ctx, loanId, "cancelled");
  },
});

export const markReturned = mutation({
  args: { loanId: v.id("loans") },
  handler: async (ctx, { loanId }) => {
    const viewer = await requireViewer(ctx);
    const loan = await getLoan(ctx, loanId);
    if (loan.lenderId !== viewer._id) fail("FORBIDDEN", "Only the lender can mark a loan returned.");
    if (loan.status !== "approved") fail("CONFLICT", "Only approved loans can be returned.");
    await ctx.db.patch(loanId, { status: "returned", returnedAt: Date.now() });
    await enqueueLoanEvent(ctx, loanId, "returned");
  },
});

export const myRequests = query({
  args: {},
  handler: async (ctx) => {
    const viewer = await requireViewer(ctx);
    const loans = await ctx.db
      .query("loans")
      .withIndex("by_borrower", (q) => q.eq("borrowerId", viewer._id))
      .order("desc")
      .take(100);
    return await Promise.all(loans.map((l) => present(ctx, l)));
  },
});

export const incoming = query({
  args: {},
  handler: async (ctx) => {
    const viewer = await requireViewer(ctx);
    const loans = await ctx.db
      .query("loans")
      .withIndex("by_lender", (q) => q.eq("lenderId", viewer._id))
      .order("desc")
      .take(100);
    return await Promise.all(loans.map((l) => present(ctx, l)));
  },
});

export const all = query({
  args: {},
  handler: async (ctx) => {
    await requireAdmin(ctx);
    const loans = await ctx.db.query("loans").order("desc").take(200);
    return await Promise.all(loans.map((l) => present(ctx, l)));
  },
});
