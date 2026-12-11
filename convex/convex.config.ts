import { defineApp } from "convex/server";
import { v } from "convex/values";

const app = defineApp({
  env: {
    CLERK_JWT_ISSUER_DOMAIN: v.string(),
    CONVEX_TO_N8N_SECRET: v.string(),
    N8N_TO_CONVEX_SECRET: v.string(),
    // unset = events are recorded as "skipped" (app works without n8n)
    N8N_LOAN_EVENTS_WEBHOOK_URL: v.optional(v.string()),
  },
});

export default app;
