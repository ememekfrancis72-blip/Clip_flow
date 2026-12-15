"use client";

import { useEffect, useState } from "react";

export default function AdminDashboardPage() {
  const [data, setData] = useState<Record<string, unknown> | null>(null);
  useEffect(() => {
    void fetch("/api/admin/overview").then((r) => r.json()).then(setData);
  }, []);
  if (!data) return <p className="text-muted">Loading…</p>;
  const items = [
    ["Total users", data.totalUsers],
    ["Free", data.freeUsers],
    ["Pro", data.proUsers],
    ["Premium", data.premiumUsers],
    ["Internal members", data.internalMembers],
    ["Projects", data.projects],
    ["Clips", data.clips],
    ["Failed jobs", data.failedJobs],
    ["Voiceovers", data.voiceovers],
    ["Internal usage events", data.internalUsage],
    ["Internal provider cost", data.internalCost],
    ["Team limit", data.teamLimit],
  ];
  return (
    <div>
      <h1 className="mb-4 text-2xl font-semibold text-purple-300">Dashboard</h1>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-4">
        {items.map(([label, value]) => (
          <div key={String(label)} className="rounded-lg border border-white/10 bg-white/5 p-3">
            <div className="text-xs text-muted">{String(label)}</div>
            <div className="text-xl font-semibold">{String(value)}</div>
          </div>
        ))}
      </div>
    </div>
  );
}