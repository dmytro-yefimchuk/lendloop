import type { Id } from "./_generated/dataModel";
import { internalMutation } from "./_generated/server";
import { todayUtc } from "./lib/dates";

// Local demo data (one loan is overdue): npx convex run seed:demo
export const demo = internalMutation({
  args: {},
  handler: async (ctx) => {
    const existing = await ctx.db
      .query("users")
      .withIndex("by_token", (q) => q.eq("tokenIdentifier", "demo|alice"))
      .unique();
    if (existing) return "already seeded";

    const day = (offset: number) => todayUtc(Date.now() + offset * 86_400_000);
    const user = (key: string, name: string) =>
      ctx.db.insert("users", {
        tokenIdentifier: `demo|${key}`,
        name,
        email: `${key}@example.test`,
        role: "user",
        trustedLender: false,
      });
    const alice = await user("alice", "Alice (demo)");
    const bob = await user("bob", "Bob (demo)");

    const tool = (ownerId: Id<"users">, name: string, category: "power_tools" | "garden" | "camping" | "kitchen" | "hand_tools", description: string) =>
      ctx.db.insert("tools", { ownerId, name, category, condition: "good", description });
    const drill = await tool(alice, "Cordless drill", "power_tools", "18V with two batteries and a bit set.");
    const ladder = await tool(alice, "Extension ladder (4 m)", "hand_tools", "Aluminium, folds to 2 m.");
    await tool(alice, "Hedge trimmer", "garden", "Electric, 50 cm blade.");
    const tent = await tool(bob, "4-person tent", "camping", "Easy setup, used twice.");
    await tool(bob, "Stand mixer", "kitchen", "With dough hook and whisk.");

    // overdue
    await ctx.db.insert("loans", { toolId: drill, lenderId: alice, borrowerId: bob, startDate: day(-5), endDate: day(-2), status: "approved", decidedAt: Date.now() });
    // pending
    await ctx.db.insert("loans", { toolId: ladder, lenderId: alice, borrowerId: bob, startDate: day(2), endDate: day(3), status: "requested" });
    // upcoming
    await ctx.db.insert("loans", { toolId: tent, lenderId: bob, borrowerId: alice, startDate: day(7), endDate: day(9), status: "approved", decidedAt: Date.now() });
    return "seeded";
  },
});
