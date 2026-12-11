"use client";

import { UserButton } from "@clerk/nextjs";
import { AuthLoading, Authenticated, Unauthenticated } from "convex/react";
import { Dashboard } from "@/components/Dashboard";
import { PublicHome } from "@/components/PublicHome";
import { Loading } from "@/components/ui";

export default function Home() {
  return (
    <div className="mx-auto max-w-5xl px-4 py-6">
      <header className="mb-8 flex items-center justify-between">
        <span className="text-xl font-semibold tracking-tight">
          Lend<span className="text-emerald-700">Loop</span>
        </span>
        <Authenticated>
          <UserButton />
        </Authenticated>
      </header>
      <main>
        <AuthLoading>
          <Loading />
        </AuthLoading>
        <Unauthenticated>
          <PublicHome />
        </Unauthenticated>
        <Authenticated>
          <Dashboard />
        </Authenticated>
      </main>
    </div>
  );
}
