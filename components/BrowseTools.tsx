"use client";

import { useMutation, useQuery } from "convex/react";
import { useState } from "react";
import { api } from "@/convex/_generated/api";
import type { Doc, Id } from "@/convex/_generated/dataModel";
import { CATEGORY_LABELS, CONDITION_LABELS, todayIso } from "@/lib/labels";
import { Badge, Button, Card, ConfirmButton, Empty, ErrorText, Loading, inputClass, useRun } from "./ui";

type Category = Doc<"tools">["category"];

export function BrowseTools({ isAdmin }: { isAdmin: boolean }) {
  const [category, setCategory] = useState<Category | undefined>();
  const tools = useQuery(api.tools.list, { category });
  const remove = useMutation(api.tools.remove);
  const { run, error } = useRun();

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2" role="group" aria-label="Filter by category">
        <Chip active={!category} onClick={() => setCategory(undefined)}>All</Chip>
        {(Object.keys(CATEGORY_LABELS) as Category[]).map((c) => (
          <Chip key={c} active={category === c} onClick={() => setCategory(c)}>
            {CATEGORY_LABELS[c]}
          </Chip>
        ))}
      </div>
      <ErrorText error={error} />
      {tools === undefined ? (
        <Loading />
      ) : tools.length === 0 ? (
        <Empty>{category ? "No tools in this category yet." : "No tools listed yet."}</Empty>
      ) : (
        <ul className="grid gap-3 md:grid-cols-2">
          {tools.map((t) => (
            <li key={t._id}>
              <Card className="space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h3 className="font-medium">{t.name}</h3>
                    <p className="text-xs text-stone-500">
                      {CATEGORY_LABELS[t.category]} · {CONDITION_LABELS[t.condition]} · by {t.isMine ? "you" : t.ownerName}
                      {t.ownerTrusted && <Badge className="ml-1 bg-emerald-100 text-emerald-800">Trusted Lender</Badge>}
                    </p>
                  </div>
                  {t.availability.status === "available" ? (
                    <Badge className="bg-emerald-100 text-emerald-800">Available</Badge>
                  ) : t.availability.until < todayIso() ? (
                    <Badge className="bg-red-100 text-red-800">Overdue since {t.availability.until}</Badge>
                  ) : (
                    <Badge className="bg-amber-100 text-amber-800">On loan until {t.availability.until}</Badge>
                  )}
                </div>
                {t.description && <p className="text-sm text-stone-600">{t.description}</p>}
                <div className="flex flex-wrap items-center gap-2">
                  {!t.isMine && <RequestForm toolId={t._id} />}
                  {isAdmin && !t.isMine && (
                    <ConfirmButton confirmLabel="Remove for everyone" onConfirm={() => run(() => remove({ toolId: t._id }))}>
                      Remove listing
                    </ConfirmButton>
                  )}
                </div>
              </Card>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Chip({ active, children, onClick }: { active: boolean; children: React.ReactNode; onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      aria-pressed={active}
      className={`rounded-full px-3 py-1 text-sm ${active ? "bg-stone-900 text-white" : "bg-white text-stone-700 ring-1 ring-stone-300 hover:bg-stone-100"}`}
    >
      {children}
    </button>
  );
}

function RequestForm({ toolId }: { toolId: Id<"tools"> }) {
  const request = useMutation(api.loans.request);
  const [open, setOpen] = useState(false);
  const [startDate, setStart] = useState(todayIso());
  const [endDate, setEnd] = useState(todayIso());
  const [sent, setSent] = useState(false);
  const { run, pending, error } = useRun();

  if (!open) {
    return (
      <span className="flex items-center gap-2">
        <Button onClick={() => { setSent(false); setOpen(true); }}>Request to borrow</Button>
        {sent && <span className="text-sm text-emerald-700">Request sent, see My requests.</span>}
      </span>
    );
  }

  return (
    <form
      className="w-full space-y-2"
      onSubmit={async (e) => {
        e.preventDefault();
        const id = await run(() => request({ toolId, startDate, endDate }));
        if (id) {
          setSent(true);
          setOpen(false);
        }
      }}
    >
      <div className="flex flex-wrap items-end gap-2">
        <label className="text-xs text-stone-600">
          From
          <input type="date" className={inputClass} min={todayIso()} value={startDate} onChange={(e) => setStart(e.target.value)} required />
        </label>
        <label className="text-xs text-stone-600">
          Until
          <input type="date" className={inputClass} min={startDate} value={endDate} onChange={(e) => setEnd(e.target.value)} required />
        </label>
        <Button type="submit" disabled={pending}>Send request</Button>
        <Button type="button" variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
      </div>
      <ErrorText error={error} />
    </form>
  );
}
