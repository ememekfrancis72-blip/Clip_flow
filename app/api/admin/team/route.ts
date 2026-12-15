import { getCurrentUser } from "@/lib/auth";
import { fail, isSameOrigin, json } from "@/lib/api";
import { canAccessAdmin, hasPermission } from "@/lib/entitlements";
import {
  listTeam,
  listInvitations,
  createInvitation,
  revokeInvitation,
  updateTeamMember,
  revokeTeamMember,
  teamLimit,
  setTeamLimit,
} from "@/lib/admin";

export const dynamic = "force-dynamic";

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return fail("Unauthorized", 401);
  if (!canAccessAdmin(user.id)) return fail("Forbidden", 403);
  return json({ members: listTeam(), invitations: listInvitations(), limit: teamLimit() });
}

export async function POST(req: Request) {
  if (!isSameOrigin(req)) return fail("Cross-origin request rejected.", 403);
  const user = await getCurrentUser();
  if (!user) return fail("Unauthorized", 401);
  if (!canAccessAdmin(user.id)) return fail("Forbidden", 403);
  if (!hasPermission(user.id, "admin.team.manage")) return fail("Permission denied.", 403);
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return fail("Invalid body.");
  const action = String(body.action || "");
  if (action === "invite") {
    const email = String(body.email || "").trim();
    const role = String(body.role || "internal_tester");
    const expiresAt = body.expiresAt ? String(body.expiresAt) : null;
    try {
      const inv = createInvitation(user.id, email, role, expiresAt);
      return json({ ok: true, invitationId: inv.id, token: inv.token });
    } catch (e) {
      return fail(e instanceof Error ? e.message : "Invite failed.");
    }
  }
  if (action === "revoke_invite") {
    revokeInvitation(user.id, String(body.invitationId || ""));
    return json({ ok: true });
  }
  if (action === "update_member") {
    updateTeamMember(user.id, String(body.userId || ""), {
      role: body.role ? String(body.role) : undefined,
      expiresAt: body.expiresAt !== undefined ? (body.expiresAt ? String(body.expiresAt) : null) : undefined,
      active: body.active !== undefined ? Boolean(body.active) : undefined,
    });
    return json({ ok: true });
  }
  if (action === "revoke_member") {
    revokeTeamMember(user.id, String(body.userId || ""), String(body.reason || ""));
    return json({ ok: true });
  }
  if (action === "set_limit") {
    setTeamLimit(Number(body.limit), user.id);
    return json({ ok: true });
  }
  return fail("Unknown action.");
}