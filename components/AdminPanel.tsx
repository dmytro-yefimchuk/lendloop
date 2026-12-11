"use client";

import { useMutation, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { timeAgo } from "@/lib/labels";
import { LoanList } from "./LoanList";
import { Badge, Button, Card, ErrorText, Loading, useRun } from "./ui";

export function AdminPanel() {
  const loans = useQuery(api.loans.all);
  const users = useQuery(api.admin.users);
  const failed = useQuery(api.admin.failedAutomations);
  const setTrusted = useMutation(api.admin.setTrustedLender);
  const retry = useMutation(api.admin.retryAutomation);
  const { run, error } = useRun();

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_320px]">
      <section className="space-y-6">
        {failed && failed.length > 0 && (
          <div>
            <h2 className="mb-3 font-semibold text-red-800">Failed automations</h2>
            <Card className="divide-y divide-stone-100 p-0">
              {failed.map((f) => (
                <div key={f._id} className="flex items-center justify-between gap-2 px-4 py-2 text-sm">
                  <div>
                    {f.kind === "overdue_reminder" ? "Overdue reminder" : `${f.event} notification`}, {f.attempts} attempt
                    {f.attempts === 1 ? "" : "s"}, {timeAgo(f.at)}
                    {f.detail && <p className="text-xs text-stone-500">{f.detail}</p>}
                  </div>
                  {f.kind === "loan_event" && (
                    <Button variant="secondary" onClick={() => run(() => retry({ eventId: f._id }))}>
                      Retry
                    </Button>
                  )}
                </div>
              ))}
            </Card>
          </div>
        )}
        <div>
          <h2 className="mb-3 font-semibold">All loans</h2>
          <LoanList loans={loans} mode="admin" empty="No loans yet." />
        </div>
      </section>
      <section>
        <h2 className="mb-3 font-semibold">Neighbors</h2>
        <ErrorText error={error} />
        {users === undefined ? (
          <Loading />
        ) : (
          <Card className="divide-y divide-stone-100 p-0">
            {users.map((u) => (
              <div key={u._id} className="flex items-center justify-between gap-2 px-4 py-2">
                <div className="text-sm">
                  {u.name}
                  {u.role === "admin" && <Badge className="ml-1 bg-stone-200 text-stone-700">admin</Badge>}
                </div>
                <Button
                  variant={u.trustedLender ? "primary" : "secondary"}
                  onClick={() => run(() => setTrusted({ userId: u._id, trusted: !u.trustedLender }))}
                  aria-pressed={u.trustedLender}
                >
                  {u.trustedLender ? "Trusted Lender" : "Mark trusted"}
                </Button>
              </div>
            ))}
          </Card>
        )}
      </section>
    </div>
  );
}
