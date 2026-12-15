"use client";

import { useEffect, useState } from "react";

export default function AdminAuditPage() {
  const [rows, setRows] = useState<any[]>([]);
  useEffect(() => {
    void fetch("/api/admin/audit").then((r) => r.json()).then((d) => setRows(d.audit || []));
  }, []);
  return (
    <div>
      <h1 className="mb-4 text-2xl font-semibold text-purple-300">Audit Log</h1>
      <ul className="space-y-1 text-sm">
        {rows.map((r) => (
          <li key={r.id} className="rounded border border-white/5 p-2">
            {r.created_at} — {r.action} by {r.actor_user_id} on {r.target_type}:{r.target_id}
          </li>
        ))}
      </ul>
    </div>
  );
}