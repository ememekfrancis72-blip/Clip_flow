"use client";

import { useEffect, useState } from "react";

export default function AdminFlagsPage() {
  const [flags, setFlags] = useState<any[]>([]);
  const load = () => fetch("/api/admin/flags").then((r) => r.json()).then((d) => setFlags(d.flags || []));
  useEffect(() => { void load(); }, []);

  async function toggle(key: string, enabled: boolean) {
    await fetch("/api/admin/flags", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key, enabled }),
    });
    load();
  }

  return (
    <div>
      <h1 className="mb-4 text-2xl font-semibold text-purple-300">Feature Flags</h1>
      <ul className="space-y-2">
        {flags.map((f) => (
          <li key={f.key} className="flex items-center justify-between rounded border border-white/5 p-3 text-sm">
            <div>
              <div className="font-medium">{f.name}</div>
              <div className="text-xs text-muted">{f.description}</div>
            </div>
            <button
              className={`rounded px-3 py-1 ${f.enabled ? "bg-green-600" : "bg-gray-600"}`}
              onClick={() => toggle(f.key, !f.enabled)}
            >
              {f.enabled ? "On" : "Off"}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}