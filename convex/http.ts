import { httpRouter } from "convex/server";
import { internal } from "./_generated/api";
import { env, httpAction } from "./_generated/server";
import { todayUtc } from "./lib/dates";
import { SIGNATURE_HEADER, TIMESTAMP_HEADER, verifyBody } from "./lib/signing";

const MAX_BODY_BYTES = 16 * 1024;

const json = (status: number, data: unknown) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  });

async function readSigned(request: Request): Promise<unknown | Response> {
  const declared = Number(request.headers.get("content-length") ?? 0);
  if (declared > MAX_BODY_BYTES) return json(413, { error: "body too large" });
  const raw = await request.text();
  if (new TextEncoder().encode(raw).length > MAX_BODY_BYTES) {
    return json(413, { error: "body too large" });
  }
  const ok = await verifyBody(
    env.N8N_TO_CONVEX_SECRET,
    raw,
    request.headers.get(TIMESTAMP_HEADER),
    request.headers.get(SIGNATURE_HEADER),
  );
  if (!ok) return json(401, { error: "invalid signature" });
  try {
    return raw ? JSON.parse(raw) : {};
  } catch {
    return json(400, { error: "invalid json" });
  }
}

const http = httpRouter();

// POST so the signature covers a body; n8n may pass {"asOf": "YYYY-MM-DD"}
http.route({
  path: "/automation/overdue-loans",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const body = await readSigned(request);
    if (body instanceof Response) return body;
    const asOf = (body as { asOf?: unknown }).asOf;
    if (
      asOf !== undefined &&
      (typeof asOf !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(asOf) || asOf > todayUtc())
    ) {
      return json(400, { error: "asOf must be a past or current date (YYYY-MM-DD)" });
    }
    const result = await ctx.runQuery(internal.automation.overdueLoans, {
      asOf: asOf as string | undefined,
    });
    return json(200, result);
  }),
});

http.route({
  path: "/automation/reminders",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const body = await readSigned(request);
    if (body instanceof Response) return body;
    const b = body as Record<string, unknown>;
    if (
      typeof b.loanId !== "string" ||
      typeof b.idempotencyKey !== "string" ||
      (b.status !== "sent" && b.status !== "failed") ||
      (b.channel !== undefined && typeof b.channel !== "string") ||
      (b.detail !== undefined && typeof b.detail !== "string")
    ) {
      return json(400, { error: "invalid payload" });
    }
    const result = await ctx.runMutation(internal.automation.recordReminder, {
      loanId: b.loanId,
      idempotencyKey: b.idempotencyKey,
      status: b.status,
      channel: b.channel as string | undefined,
      detail: b.detail as string | undefined,
    });
    return json(result.ok ? 200 : 422, result);
  }),
});

export default http;
