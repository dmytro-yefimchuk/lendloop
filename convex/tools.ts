import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { mutation, query, type QueryCtx } from "./_generated/server";
import { enqueueLoanEvent } from "./automation";
import { fail, isAdmin, requireViewer } from "./lib/access";
import { todayUtc } from "./lib/dates";
import { category, condition } from "./schema";

const MAX_NAME = 80;
const MAX_DESCRIPTION = 500;

function clean(input: { name: string; description: string }) {
  const name = input.name.trim();
  const description = input.description.trim();
  if (!name) fail("INVALID", "Name is required.");
  if (name.length > MAX_NAME) fail("INVALID", "Name is too long.");
  if (description.length > MAX_DESCRIPTION) fail("INVALID", "Description is too long.");
  return { name, description };
}

// Approved loan that has started and isn't returned yet (overdue ones included).
async function currentLoan(ctx: QueryCtx, toolId: Id<"tools">) {
  const today = todayUtc();
  const approved = await ctx.db
    .query("loans")
    .withIndex("by_tool_status", (q) => q.eq("toolId", toolId).eq("status", "approved"))
    .collect();
  return approved.find((l) => l.startDate <= today) ?? null;
}

async function activeTools(ctx: QueryCtx, cat?: Doc<"tools">["category"]) {
  const rows = cat
    ? await ctx.db
        .query("tools")
        .withIndex("by_category", (q) => q.eq("category", cat))
        .order("desc")
        .take(200)
    : await ctx.db.query("tools").order("desc").take(200);
  return rows.filter((t) => t.removedAt === undefined);
}

// Public: name and category only.
export const listPublic = query({
  args: {},
  handler: async (ctx) => {
    const tools = await activeTools(ctx);
    const out: { _id: Id<"tools">; name: string; category: string }[] = [];
    for (const t of tools) {
      if (!(await currentLoan(ctx, t._id))) {
        out.push({ _id: t._id, name: t.name, category: t.category });
      }
    }
    return out;
  },
});

export const list = query({
  args: { category: v.optional(category) },
  handler: async (ctx, args) => {
    const viewer = await requireViewer(ctx);
    const tools = await activeTools(ctx, args.category);
    return await Promise.all(
      tools.map(async (t) => {
        const owner = await ctx.db.get(t.ownerId);
        const loan = await currentLoan(ctx, t._id);
        return {
          _id: t._id,
          name: t.name,
          category: t.category,
          condition: t.condition,
          description: t.description,
          ownerName: owner?.name ?? "Unknown",
          ownerTrusted: owner?.trustedLender ?? false,
          isMine: t.ownerId === viewer._id,
          availability: loan
            ? { status: "on_loan" as const, until: loan.endDate }
            : { status: "available" as const },
        };
      }),
    );
  },
});

export const mine = query({
  args: {},
  handler: async (ctx) => {
    const viewer = await requireViewer(ctx);
    const tools = await ctx.db
      .query("tools")
      .withIndex("by_owner", (q) => q.eq("ownerId", viewer._id))
      .order("desc")
      .collect();
    const active = tools.filter((t) => t.removedAt === undefined);
    return await Promise.all(
      active.map(async (t) => {
        const pending = await ctx.db
          .query("loans")
          .withIndex("by_tool_status", (q) => q.eq("toolId", t._id).eq("status", "requested"))
          .collect();
        const loan = await currentLoan(ctx, t._id);
        return { ...t, pendingRequests: pending.length, onLoanUntil: loan?.endDate ?? null };
      }),
    );
  },
});

export const create = mutation({
  args: { name: v.string(), category, condition, description: v.string() },
  handler: async (ctx, args) => {
    const viewer = await requireViewer(ctx);
    const { name, description } = clean(args);
    return await ctx.db.insert("tools", {
      ownerId: viewer._id,
      name,
      category: args.category,
      condition: args.condition,
      description,
    });
  },
});

export const update = mutation({
  args: {
    toolId: v.id("tools"),
    name: v.string(),
    category,
    condition,
    description: v.string(),
  },
  handler: async (ctx, args) => {
    const viewer = await requireViewer(ctx);
    const tool = await ctx.db.get(args.toolId);
    if (!tool || tool.removedAt !== undefined) fail("NOT_FOUND", "Tool not found.");
    // owner only - admins can remove a listing but not edit it
    if (tool.ownerId !== viewer._id) fail("FORBIDDEN", "You can only edit your own listings.");
    const { name, description } = clean(args);
    await ctx.db.patch(tool._id, {
      name,
      category: args.category,
      condition: args.condition,
      description,
    });
  },
});

export const remove = mutation({
  args: { toolId: v.id("tools") },
  handler: async (ctx, { toolId }) => {
    const viewer = await requireViewer(ctx);
    const tool = await ctx.db.get(toolId);
    if (!tool || tool.removedAt !== undefined) fail("NOT_FOUND", "Tool not found.");
    if (tool.ownerId !== viewer._id && !isAdmin(viewer)) {
      fail("FORBIDDEN", "You can only delete your own listings.");
    }
    if (await currentLoan(ctx, toolId)) {
      fail("CONFLICT", "This tool is out on loan. Mark it returned first.");
    }
    // soft delete so existing loans still show the tool name
    await ctx.db.patch(toolId, { removedAt: Date.now(), removedBy: viewer._id });

    // close pending requests and future bookings, and let the borrowers know
    const today = todayUtc();
    for (const status of ["requested", "approved"] as const) {
      const loans = await ctx.db
        .query("loans")
        .withIndex("by_tool_status", (q) => q.eq("toolId", toolId).eq("status", status))
        .collect();
      for (const loan of loans) {
        if (status === "approved" && loan.startDate <= today) continue;
        await ctx.db.patch(loan._id, { status: "cancelled", decidedAt: Date.now() });
        await enqueueLoanEvent(ctx, loan._id, "listing_removed");
      }
    }
  },
});
