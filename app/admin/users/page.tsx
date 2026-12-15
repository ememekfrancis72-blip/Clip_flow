"use client";

import { useEffect, useState } from "react";

type User = { id: string; email: string; name: string; plan: string; role: string; created_at: string };

export default function AdminUsersPage() {
  const [q, setQ] = useState("");
  const [users, setUsers] = useState<User[]>([]);
  const load = () => {
    fetch(`/api/admin/users?q=${encodeURIComponent(q)}`).then((r) => r.json()).then((d) => setUsers(d.users || []));
  };
  useEffect(() => { void load(); }, []);
  return (
    <div>
      <h1 className="mb-4 text-2xl font-semibold text-purple-300">Users</h1>
      <div className="mb-3 flex gap-2">
        <input className="rounded border border-white/10 bg-black/30 px-2 py-1 text-sm" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search" />
        <button className="rounded bg-purple-600 px-3 py-1 text-sm" onClick={load}>Search</button>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-muted">
              <th className="p-2">Email</th>
              <th className="p-2">Name</th>
              <th className="p-2">Plan</th>
              <th className="p-2">Role</th>
              <th className="p-2">Created</th>
            </tr>
          </thead>
          <tbody>
            {users.map((u) => (
              <tr key={u.id} className="border-t border-white/5">
                <td className="p-2">{u.email}</td>
                <td className="p-2">{u.name}</td>
                <td className="p-2">{u.plan}</td>
                <td className="p-2">{u.role}</td>
                <td className="p-2">{u.created_at}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}