"use client";

import { useEffect, useState } from "react";

export default function AdminUsagePage() {
  const [rows, setRows] = useState<any[]>([]);
  useEffect(() => {
    void fetch("/api/admin/usage").then((r) => r.json()).then((d) => setRows(d.usage || []));
  }, []);
  return (
    <div>
      <h1 className="mb-4 text-2xl font-semibold text-purple-300">Internal Usage</h1>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-muted">
              <th className="p-2">User</th>
              <th className="p-2">Feature</th>
              <th className="p-2">Duration</th>
              <th className="p-2">Quality</th>
              <th className="p-2">Est. credits</th>
              <th className="p-2">Date</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className="border-t border-white/5">
                <td className="p-2">{r.email}</td>
                <td className="p-2">{r.feature}</td>
                <td className="p-2">{r.video_duration}</td>
                <td className="p-2">{r.output_quality}</td>
                <td className="p-2">{r.estimated_credit_cost}</td>
                <td className="p-2">{r.created_at}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}