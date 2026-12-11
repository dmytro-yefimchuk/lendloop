"use client";

import { useMutation, useQuery } from "convex/react";
import { useState } from "react";
import { api } from "@/convex/_generated/api";
import type { Doc } from "@/convex/_generated/dataModel";
import { CATEGORY_LABELS, CONDITION_LABELS } from "@/lib/labels";
import { Badge, Button, Card, ConfirmButton, Empty, ErrorText, Loading, inputClass, useRun } from "./ui";

type Tool = Doc<"tools">;
type Draft = Pick<Tool, "name" | "category" | "condition" | "description">;
const EMPTY: Draft = { name: "", category: "power_tools", condition: "good", description: "" };

export function MyListings() {
  const tools = useQuery(api.tools.mine);
  const remove = useMutation(api.tools.remove);
  const [editing, setEditing] = useState<Tool | null>(null);
  const { run, error } = useRun();

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_320px]">
      <div className="space-y-3">
        <ErrorText error={error} />
        {tools === undefined ? (
          <Loading />
        ) : tools.length === 0 ? (
          <Empty>You haven&apos;t listed anything yet. Add your first tool on the right.</Empty>
        ) : (
          tools.map((t) => (
            <Card key={t._id} className="flex items-start justify-between gap-3">
              <div>
                <h3 className="font-medium">{t.name}</h3>
                <p className="text-xs text-stone-500">
                  {CATEGORY_LABELS[t.category]} · {CONDITION_LABELS[t.condition]}
                </p>
                {t.description && <p className="mt-1 text-sm text-stone-600">{t.description}</p>}
                <div className="mt-1 flex gap-1">
                  {t.onLoanUntil && <Badge className="bg-amber-100 text-amber-800">On loan until {t.onLoanUntil}</Badge>}
                  {t.pendingRequests > 0 && (
                    <Badge className="bg-sky-100 text-sky-800">
                      {t.pendingRequests} pending request{t.pendingRequests > 1 ? "s" : ""}
                    </Badge>
                  )}
                </div>
              </div>
              <div className="flex shrink-0 gap-2">
                <Button variant="secondary" onClick={() => setEditing(t)}>Edit</Button>
                <ConfirmButton
                  confirmLabel="Delete"
                  onConfirm={() =>
                    run(async () => {
                      await remove({ toolId: t._id });
                      if (editing?._id === t._id) setEditing(null);
                    })
                  }
                >
                  Delete
                </ConfirmButton>
              </div>
            </Card>
          ))
        )}
      </div>
      <ToolForm key={editing?._id ?? "new"} tool={editing} onDone={() => setEditing(null)} />
    </div>
  );
}

function ToolForm({ tool, onDone }: { tool: Tool | null; onDone: () => void }) {
  const create = useMutation(api.tools.create);
  const update = useMutation(api.tools.update);
  const [draft, setDraft] = useState<Draft>(tool ?? EMPTY);
  const { run, pending, error } = useRun();
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((d) => ({ ...d, [key]: value }));

  return (
    <Card className="h-fit">
      <form
        className="space-y-3"
        onSubmit={async (e) => {
          e.preventDefault();
          const fields = {
            name: draft.name,
            category: draft.category,
            condition: draft.condition,
            description: draft.description,
          };
          const ok = await run(async () => {
            if (tool) await update({ toolId: tool._id, ...fields });
            else await create(fields);
            return true;
          });
          if (ok) {
            setDraft(EMPTY);
            onDone();
          }
        }}
      >
        <h3 className="font-semibold">{tool ? "Edit listing" : "List a tool"}</h3>
        <label className="block text-xs text-stone-600">
          Name
          <input className={inputClass} value={draft.name} maxLength={80} onChange={(e) => set("name", e.target.value)} required />
        </label>
        <label className="block text-xs text-stone-600">
          Category
          <select className={inputClass} value={draft.category} onChange={(e) => set("category", e.target.value as Draft["category"])}>
            {Object.entries(CATEGORY_LABELS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </label>
        <label className="block text-xs text-stone-600">
          Condition
          <select className={inputClass} value={draft.condition} onChange={(e) => set("condition", e.target.value as Draft["condition"])}>
            {Object.entries(CONDITION_LABELS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </label>
        <label className="block text-xs text-stone-600">
          Short description
          <textarea className={inputClass} rows={3} maxLength={500} value={draft.description} onChange={(e) => set("description", e.target.value)} />
        </label>
        <ErrorText error={error} />
        <div className="flex gap-2">
          <Button type="submit" disabled={pending}>{tool ? "Save changes" : "Add listing"}</Button>
          {tool && <Button type="button" variant="ghost" onClick={onDone}>Cancel</Button>}
        </div>
      </form>
    </Card>
  );
}
