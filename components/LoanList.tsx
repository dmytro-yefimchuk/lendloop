"use client";

import { useMutation } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "@/convex/_generated/api";
import { STATUS_LABELS, STATUS_STYLES, timeAgo } from "@/lib/labels";
import { Badge, Button, Card, Empty, ErrorText, Loading, useRun } from "./ui";

type Loan = FunctionReturnType<typeof api.loans.myRequests>[number];
type Activity = Loan["activity"][number];
type Mode = "borrower" | "lender" | "admin";

export function LoanList({ loans, mode, empty }: { loans: Loan[] | undefined; mode: Mode; empty: string }) {
  if (loans === undefined) return <Loading />;
  if (loans.length === 0) return <Empty>{empty}</Empty>;
  return (
    <ul className="space-y-2">
      {loans.map((loan) => (
        <li key={loan._id}>
          <LoanRow loan={loan} mode={mode} />
        </li>
      ))}
    </ul>
  );
}

function describe(a: Activity) {
  const what =
    a.kind === "overdue_reminder"
      ? "Overdue reminder"
      : `${a.event.replaceAll("_", " ")} notification`.replace(/^./, (c) => c.toUpperCase());
  if (a.status === "sent") return `${what} sent ${timeAgo(a.at)}${a.channel ? ` via ${a.channel}` : ""}`;
  if (a.status === "failed") return `${what} failed ${timeAgo(a.at)}`;
  if (a.status === "skipped") return `${what} skipped (n8n not configured)`;
  return `${what} queued`;
}

function LoanRow({ loan, mode }: { loan: Loan; mode: Mode }) {
  const decide = useMutation(api.loans.decide);
  const cancel = useMutation(api.loans.cancel);
  const markReturned = useMutation(api.loans.markReturned);
  const { run, pending, error } = useRun();

  const who =
    mode === "borrower"
      ? `from ${loan.lenderName}`
      : mode === "lender"
        ? `borrower: ${loan.borrowerName}`
        : `${loan.lenderName} lends to ${loan.borrowerName}`;

  return (
    <Card className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <span className="font-medium">{loan.toolName}</span>{" "}
          <span className="text-sm text-stone-500">{who}</span>
          <p className="text-xs text-stone-500">
            {loan.startDate} to {loan.endDate}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {loan.overdue && <Badge className="bg-red-100 text-red-800">Overdue</Badge>}
          <Badge className={STATUS_STYLES[loan.status]}>{STATUS_LABELS[loan.status]}</Badge>
        </div>
      </div>

      {loan.activity.length > 0 && (
        <ul className="space-y-0.5 text-xs text-stone-500">
          {loan.activity.map((a) => (
            <li key={`${a.kind}-${a.event}-${a.at}`} className={a.status === "failed" ? "text-red-700" : undefined}>
              {describe(a)}
            </li>
          ))}
        </ul>
      )}

      <div className="flex flex-wrap gap-2">
        {mode === "lender" && loan.status === "requested" && (
          <>
            <Button disabled={pending} onClick={() => run(() => decide({ loanId: loan._id, decision: "approve" }))}>Approve</Button>
            <Button variant="secondary" disabled={pending} onClick={() => run(() => decide({ loanId: loan._id, decision: "decline" }))}>Decline</Button>
          </>
        )}
        {mode === "lender" && loan.status === "approved" && (
          <Button variant="secondary" disabled={pending} onClick={() => run(() => markReturned({ loanId: loan._id }))}>Mark returned</Button>
        )}
        {mode === "borrower" && loan.status === "requested" && (
          <Button variant="ghost" disabled={pending} onClick={() => run(() => cancel({ loanId: loan._id }))}>Cancel request</Button>
        )}
      </div>
      <ErrorText error={error} />
    </Card>
  );
}
