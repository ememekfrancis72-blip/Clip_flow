"use client";

import { useEffect, useState } from "react";
import { GlassSelect } from "@/components/glass";

export default function AdminTeamPage() {
  const [data, setData] = useState<{ members: any[]; invitations: any[]; limit: number } | null>(null);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState("internal_tester");
  const load = () => fetch("/api/admin/team").then((r) => r.json()).then(setData);
  useEffect(() => { void load(); }, []);

  async function invite() {
    const res = await fetch("/api/admin/team", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "invite", email, role }),
    });
    const j = await res.json();
    if (!res.ok) { alert(j.error); return; }
    alert(`Invitation created. Token (share securely): ${j.token}`);
    setEmail("");
    load();
  }

  async function revokeMember(userId: string) {
    await fetch("/api/admin/team", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "revoke_member", userId }),
    });
    load();
  }

  if (!data) return <p className="text-muted">Loading…</p>;
  return (
    <div>
      <h1 className="mb-4 text-2xl font-semibold text-purple-300">Internal Team</h1>
      <p className="mb-2 text-sm text-muted">Limit: {data.limit} active members.</p>
      <div className="mb-4 flex flex-wrap gap-2">
        <input className="rounded border border-white/10 bg-black/30 px-2 py-1 text-sm" placeholder="Email" value={email} onChange={(e) => setEmail(e.target.value)} />
        <GlassSelect
          value={role}
          options={[
            { value: "internal_tester", label: "Internal tester" },
            { value: "support", label: "Support" },
            { value: "super_admin", label: "Super admin" },
          ]}
          onChange={(value) => setRole(value)}
        />
        <button className="rounded bg-purple-600 px-3 py-1 text-sm" onClick={invite}>Invite</button>
      </div>
      <h2 className="mb-2 text-lg">Members</h2>
      <ul className="mb-4 space-y-1 text-sm">
        {data.members.map((m: any) => (
          <li key={m.id} className="flex items-center justify-between rounded border border-white/5 p-2">
            <span>{m.email} — {m.role} {m.active ? "" : "(suspended)"}</span>
            <button className="text-red-300" onClick={() => revokeMember(m.user_id)}>Revoke</button>
          </li>
        ))}
      </ul>
      <h2 className="mb-2 text-lg">Invitations</h2>
      <ul className="space-y-1 text-sm">
        {data.invitations.map((i: any) => (
          <li key={i.id} className="rounded border border-white/5 p-2">
            {i.email} — {i.role} {i.accepted_at ? "(accepted)" : i.revoked_at ? "(revoked)" : "(pending)"}
          </li>
        ))}
      </ul>
    </div>
  );
}