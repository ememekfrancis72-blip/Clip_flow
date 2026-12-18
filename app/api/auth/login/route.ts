import { getDb } from "@/lib/db";
import { hashPassword, setSessionCookie, verifyPassword } from "@/lib/auth";
import { fail, isSameOrigin, json } from "@/lib/api";
import { clientIp, rateLimit } from "@/lib/rate-limit";
import {
  SupabaseAuthError,
  SupabaseUser,
  adminCreateUser,
  linkLocalUser,
  signInWithPassword,
  supabaseConfigured,
} from "@/lib/supabase-auth";
import type { UserRow } from "@/lib/types";

// Hashing against this when the email is unknown keeps sign-in timing constant,
// so the endpoint cannot be used to enumerate registered addresses.
let decoyHash: string | null = null;
function getDecoyHash() {
  decoyHash ??= hashPassword("clipflow-not-a-real-password");
  return decoyHash;
}

export async function POST(req: Request) {
  if (!isSameOrigin(req)) return fail("Cross-origin request rejected.", 403);
  const limit = rateLimit(`login:${clientIp(req)}`, 12, 10 * 60_000);
  if (!limit.ok) return fail("Too many sign-in attempts. Try again shortly.", 429);

  let body: { email?: string; password?: string };
  try {
    body = await req.json();
  } catch {
    return fail("Invalid request body.");
  }
  const email = String(body.email ?? "").trim().toLowerCase();
  const password = String(body.password ?? "");
  if (!email || !password) return fail("Email and password are required.");

  if (!supabaseConfigured()) {
    return fail("Sign-in is not configured on this server.", 503);
  }

  const local = getDb().prepare("SELECT * FROM users WHERE email = ?").get(email) as
    | UserRow
    | undefined;

  let authUser: SupabaseUser | undefined;
  try {
    authUser = await signInWithPassword(email, password);
  } catch (error) {
    if (!(error instanceof SupabaseAuthError)) throw error;
    const unconfirmed =
      error.code === "email_not_confirmed" ||
      /not confirmed/i.test(error.message);
    if (unconfirmed) {
      return json(
        { error: "Please verify your email before signing in.", code: "email_not_verified", email },
        403,
      );
    }
    const invalid =
      error.status === 400 || error.status === 401 || error.status === 422;
    if (!invalid) {
      console.error("[supabase-auth] sign-in failed:", error.message);
      return fail("Sign-in is temporarily unavailable. Try again shortly.", 503);
    }

    // Pre-Supabase accounts still have a local scrypt hash. Verify it once,
    // then create the Supabase user with the same password so later sign-ins
    // go through Supabase Auth.
    const legacy = Boolean(local && local.password_hash.startsWith("scrypt$"));
    if (legacy && local && verifyPassword(password, local.password_hash)) {
      // The local scrypt password is correct. Try to migrate this account into
      // Supabase Auth so later sign-ins go through Supabase. Migration must
      // never block a valid login: if Supabase rejects the password (for example
      // because its strength policy differs from the app's), keep the user on
      // the local scrypt account and issue a session anyway.
      let migrated = false;
      try {
        authUser = await adminCreateUser(
          email,
          password,
          local.name || email.split("@")[0],
        );
        migrated = true;
      } catch (createError) {
        if (
          createError instanceof SupabaseAuthError &&
          createError.status === 409
        ) {
          // The Supabase user already exists; retry sign-in with the same password.
          try {
            authUser = await signInWithPassword(email, password);
            migrated = true;
          } catch {
            migrated = false;
          }
        } else if (
          createError instanceof SupabaseAuthError &&
          createError.status >= 500
        ) {
          console.error("[supabase-auth] legacy migration failed:", createError);
          return fail("Sign-in is temporarily unavailable. Try again shortly.", 503);
        } else {
          // Weak password or other policy mismatch: keep local auth, do not reject.
          console.error("[supabase-auth] legacy migration skipped:", createError instanceof Error ? createError.message : createError);
          migrated = false;
        }
      }
      if (!migrated) {
        // Log in using the verified local scrypt account without Supabase.
        await setSessionCookie(local.id);
        return json({
          user: { id: local.id, email: local.email, name: local.name, plan: local.plan },
        });
      }
    } else {
      if (!local) verifyPassword(password, getDecoyHash());
      return fail("Incorrect email or password.", 401);
    }
  }

  const linked = linkLocalUser(authUser!, local?.name);
  await setSessionCookie(linked.id);
  return json({
    user: { id: linked.id, email: linked.email, name: linked.name, plan: linked.plan },
  });
}
