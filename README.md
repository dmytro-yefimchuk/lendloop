# LendLoop

Borrow what you need. Lend what you don't.

LendLoop is a small neighborhood board for lending tools:
- neighbors list tools they're happy to lend;
- others request them for a date range;
- the owner approves or declines.

n8n sends the notifications and a daily reminder for overdue loans.

Stack: Next.js 16 (App Router), Clerk, Convex, n8n, TypeScript, Tailwind. Tests use Vitest + convex-test.

## Features

- **Public page:** tools that are available right now, name and category only, with a sign-in button.
- **Signed-in users** can:
  - list, edit and delete their own tools;
  - request a tool for dates, and cancel their own pending request;
  - approve or decline requests for their tools, and mark loans returned;
  - browse everything with availability and filter by category.

  The views are *My listings*, *My requests* and *Incoming requests*.
- **Admins** can remove any listing, see all loans, mark a user as Trusted Lender, and retry failed notifications.
- **Automation activity:** each loan shows its last few automation events, for example "Overdue reminder sent 2 days ago via log".

## Running it locally

You need Node 20+, Docker and a free Clerk account.

```bash
npm install
cp .env.example .env.local
```

**1. Clerk**

1. Create an application.
2. Turn on *Configure → Integrations → Convex*.
3. Under *Sessions → Customize session token*, add these claims:
   ```json
   "name": "{{user.full_name}}",
   "email": "{{user.primary_email_address}}"
   ```
4. Copy the publishable key, the secret key and the Frontend API URL into `.env.local`.

**2. Secrets.** Use one secret per direction:

```bash
echo "CONVEX_TO_N8N_SECRET=$(openssl rand -hex 32)" >> .env.local
echo "N8N_TO_CONVEX_SECRET=$(openssl rand -hex 32)" >> .env.local
```

**3. Convex.** Keep it running. Without a Convex login it starts a local backend on ports 3210/3211.

```bash
npm run convex
```

Then, in another terminal:

```bash
set -a; . ./.env.local; set +a
npx convex env set CLERK_JWT_ISSUER_DOMAIN "$CLERK_JWT_ISSUER_DOMAIN"
npx convex env set CONVEX_TO_N8N_SECRET "$CONVEX_TO_N8N_SECRET"
npx convex env set N8N_TO_CONVEX_SECRET "$N8N_TO_CONVEX_SECRET"
npx convex env set N8N_LOAN_EVENTS_WEBHOOK_URL http://localhost:5678/webhook/lendloop-loan-events
npm run seed   # optional demo data, one loan is already overdue
```

**4. n8n**

```bash
cp n8n/.env.example n8n/.env   # same two secrets + N8N_ENCRYPTION_KEY
docker compose up -d
```

- On each start, compose imports `n8n/workflows/*.json` and activates the two triggered workflows. Edits made in the n8n UI get overwritten, so export them back into the folder before restarting.
- The editor is at http://localhost:5678.
- If Convex runs in the cloud, export `CONVEX_SITE_URL=https://<deployment>.convex.site` in your shell, or put it in a root `.env`, before `docker compose up`.

**5. App**

```bash
npm run dev   # http://localhost:3000
```

**6. Make yourself admin.** Sign in once, then run:

```bash
npx convex run users:setRole '{"email":"you@example.com","role":"admin"}'
```

**Tests:** `npm test`

## Environment variables

| Variable | Where | What for |
|---|---|---|
| `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY` | `.env.local` | Clerk in Next.js |
| `NEXT_PUBLIC_CONVEX_URL` | `.env.local` (written by `convex dev`) | Convex client |
| `CLERK_JWT_ISSUER_DOMAIN` | Convex | Issuer Convex trusts for Clerk tokens |
| `CONVEX_TO_N8N_SECRET` | Convex + `n8n/.env` | Convex signs loan events |
| `N8N_TO_CONVEX_SECRET` | Convex + `n8n/.env` | n8n signs its calls to Convex |
| `N8N_LOAN_EVENTS_WEBHOOK_URL` | Convex (optional) | If unset, events are stored as `skipped` and the app works without n8n |
| `N8N_ENCRYPTION_KEY` | `n8n/.env` | n8n credential encryption |
| `CONVEX_SITE_URL` | shell / root `.env` | Convex HTTP actions URL as seen from the n8n container |

The Convex variables are declared in `convex/convex.config.ts`, so a deploy with a missing secret fails at deploy time instead of at runtime.

## How it's put together

```mermaid
flowchart LR
  B[Next.js + Clerk] -- Clerk token --> C[(Convex)]
  C -- signed POST --> W1[n8n: loan notifications]
  S[n8n: daily reminders] -- signed POST /automation/overdue-loans --> C
  S -- signed POST /automation/reminders --> C
  W1 -. fails .-> E[n8n: error handler]
  S -. fails .-> E
```

```
app/, components/    UI: public page and the signed-in dashboard
convex/
  schema.ts          users, tools, loans, automationEvents
  lib/access.ts      getViewer / requireViewer / requireAdmin
  lib/signing.ts     HMAC sign/verify
  tools.ts loans.ts admin.ts users.ts
  automation.ts      outgoing events, retries, overdue query, reminder write-back
  http.ts            endpoints n8n calls
  crons.ts           re-queues stuck events
n8n/workflows/       exported workflows
```

### Access control

All rules are enforced in the Convex functions; the UI only hides buttons.

- **Who the caller is.** Every function that touches private data loads the user from the verified Clerk token with `requireViewer` or `requireAdmin`. A user id is never taken from the arguments.
- **Ownership.**
  - Only the owner edits a listing; the owner or an admin can remove it.
  - Only the lender approves, declines or marks returned; only the borrower cancels.
  - These checks are tested in `convex/rbac.test.ts`.
- **Roles.**
  - New users are always `user`.
  - `setRole` is an internal mutation, so it can only be run from the CLI or the dashboard. There's no way to promote yourself from the client.
- **The public query** returns only `_id`, `name` and `category`.
- **Booking rules** are enforced on the server too:
  - no past dates, at most 30 days;
  - a request can't overlap an approved loan. An overdue loan keeps blocking the tool until it's marked returned.
  - Approving a request declines the other requests for the same dates.
  - You can't approve a request whose dates have already started.

### n8n integration

**Signing.** Both directions use HMAC-SHA256 over `timestamp.rawBody`, with one secret per direction.
- The receiver rejects requests where the timestamp is more than 5 minutes off, and compares signatures in constant time.
- n8n verifies the **raw** body, not re-serialized JSON, so key order or whitespace can't break the check.
- The overdue fetch is a POST rather than a GET so that it has a body for the signature to cover.

**Notifications.**
1. When a loan changes, the same mutation stores an `automationEvents` row and schedules the delivery. If the mutation fails, nothing is sent.
2. The n8n workflow checks the signature (401 if it's wrong), builds the message and "sends" it. Sending is a log line, which you can see under n8n Executions.

**Reminders.**
1. Every day at 09:00, n8n asks Convex for loans that are overdue and haven't been reminded yet today.
2. It sends a reminder for each loan.
3. It writes the result back with the key `reminder:<loanId>:<date>`.

**Data minimisation.**
- A notification contains only the recipient's name and email, the tool name and the dates.
- A reminder item contains the borrower's name and email, the tool name, the due date and the number of days overdue.
- No descriptions, roles or other users' details leave Convex.

**Idempotency.**
- Each loan event has the key `loan:<id>:<status>`, and n8n remembers the keys it has sent for 7 days. If Convex retries after a lost response, the person isn't notified twice.
- Reminder write-backs are upserts on their key:
  - a retry never creates a second row;
  - a late retry never turns `sent` back into `failed`.
- The reminder workflow also remembers which keys it has sent. If a write-back fails, a re-run the same day doesn't remind the borrower again.

**Failures.**
- Convex retries delivery after 30 s, 1 min, 2 min and 4 min, then marks the event `failed`.
- If a scheduled delivery dies halfway, a cron re-queues events that have been stuck in `pending` for more than 10 minutes.
- Failed events show on the loan in red and in the admin panel, where they can be retried.
- On the n8n side, the HTTP nodes retry 3 times, and any failed run triggers the error workflow.

**Known limitations.**
- Retries can arrive out of order (for example `cancelled` before `requested`). Each message stands on its own, so that's acceptable here.
- Code nodes read secrets through `$env`, which means any Code node can read any environment variable. That's fine for a local setup. In production I'd move the secrets into n8n credentials.

## What I'd change for production

- **Real delivery:** email (Resend or Postmark) instead of the log nodes, plus per-user notification settings.
- **Secrets:** keep them in a secrets manager and support two keys at once so they can be rotated. Store seen signatures for the 5-minute window to block replays completely.
- **n8n hosting:** Postgres instead of SQLite, HTTPS, and the webhook reachable only from Convex's IPs or a private network.
- **Alerts:** the error workflow should post to Slack or page someone, not just log.
- **Scale and correctness:**
  - pagination instead of capped lists;
  - "today" in the neighborhood's time zone instead of UTC;
  - rate limits on requests;
  - an audit log for admin actions.
