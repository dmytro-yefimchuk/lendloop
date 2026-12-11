"use client";

import { useMutation, useQuery } from "convex/react";
import { useEffect, useState } from "react";
import { api } from "@/convex/_generated/api";
import { AdminPanel } from "./AdminPanel";
import { BrowseTools } from "./BrowseTools";
import { LoanList } from "./LoanList";
import { MyListings } from "./MyListings";
import { errorMessage } from "@/lib/errors";
import { ErrorText, Loading } from "./ui";

type Tab = "browse" | "listings" | "requests" | "incoming" | "admin";

export function Dashboard() {
  const store = useMutation(api.users.store);
  const me = useQuery(api.users.me);
  const [tab, setTab] = useState<Tab>("browse");
  const [setupError, setSetupError] = useState<string | null>(null);

  useEffect(() => {
    store({}).catch((err) => setSetupError(errorMessage(err)));
  }, [store]);

  if (setupError) return <ErrorText error={`Couldn't load your account: ${setupError}`} />;
  if (!me) return <Loading />;
  const isAdmin = me.role === "admin";
  const tabs: [Tab, string][] = [
    ["browse", "All tools"],
    ["listings", "My listings"],
    ["requests", "My requests"],
    ["incoming", "Incoming requests"],
    ...(isAdmin ? ([["admin", "Admin"]] as [Tab, string][]) : []),
  ];

  return (
    <div className="space-y-6">
      <nav className="flex gap-1 overflow-x-auto border-b border-stone-200" aria-label="Sections">
        {tabs.map(([id, label]) => (
          <button
            key={id}
            onClick={() => setTab(id)}
            aria-current={tab === id ? "page" : undefined}
            className={`whitespace-nowrap border-b-2 px-3 py-2 text-sm ${tab === id ? "border-emerald-700 font-medium text-emerald-800" : "border-transparent text-stone-500 hover:text-stone-800"}`}
          >
            {label}
          </button>
        ))}
      </nav>
      {tab === "browse" && <BrowseTools isAdmin={isAdmin} />}
      {tab === "listings" && <MyListings />}
      {tab === "requests" && <MyRequests />}
      {tab === "incoming" && <Incoming />}
      {tab === "admin" && isAdmin && <AdminPanel />}
    </div>
  );
}

function MyRequests() {
  const loans = useQuery(api.loans.myRequests);
  return <LoanList loans={loans} mode="borrower" empty="You haven't asked to borrow anything yet." />;
}

function Incoming() {
  const loans = useQuery(api.loans.incoming);
  return <LoanList loans={loans} mode="lender" empty="No requests for your tools yet." />;
}
