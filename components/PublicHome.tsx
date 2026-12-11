"use client";

import { SignInButton } from "@clerk/nextjs";
import { useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { CATEGORY_LABELS } from "@/lib/labels";
import { Badge, Button, Card, Empty, Loading } from "./ui";

export function PublicHome() {
  const tools = useQuery(api.tools.listPublic);
  return (
    <div className="space-y-8">
      <section className="rounded-2xl bg-emerald-800 px-6 py-10 text-white">
        <h1 className="text-3xl font-semibold tracking-tight">Borrow what you need. Lend what you don&apos;t.</h1>
        <p className="mt-2 max-w-xl text-emerald-100">
          LendLoop is a neighborhood board for sharing tools. List the drill you use twice a year,
          borrow a ladder for the weekend.
        </p>
        <SignInButton mode="modal">
          <Button variant="secondary" className="mt-6 text-stone-900">Sign in to lend or borrow</Button>
        </SignInButton>
      </section>

      <section>
        <h2 className="mb-3 text-lg font-semibold">Available now</h2>
        {tools === undefined ? (
          <Loading />
        ) : tools.length === 0 ? (
          <Empty>No tools listed yet. Be the first neighbor to lend one.</Empty>
        ) : (
          <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {tools.map((t) => (
              <li key={t._id}>
                <Card className="flex items-center justify-between">
                  <span className="font-medium">{t.name}</span>
                  <Badge className="bg-stone-100 text-stone-700">
                    {CATEGORY_LABELS[t.category as keyof typeof CATEGORY_LABELS] ?? t.category}
                  </Badge>
                </Card>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
