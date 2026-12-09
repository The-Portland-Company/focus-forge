"use client";

import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { JournalView } from "@/components/journal/journal-view";

export default function JournalPage() {
  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100">
      <div className="mx-auto max-w-6xl px-4 py-6">
        <div className="mb-6 flex items-center gap-3">
          <Link
            href="/"
            className="inline-flex items-center gap-1 rounded-md border border-zinc-800 bg-zinc-900 px-2 py-1.5 text-xs text-zinc-300 hover:bg-zinc-800"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Back
          </Link>
          <h1 className="text-lg font-semibold">Journal</h1>
        </div>
        <JournalView />
      </div>
    </div>
  );
}
