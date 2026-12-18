import { cookies } from "next/headers";
import { getDb, now } from "@/lib/db";
import { ensureSubscription, setSessionCookie } from "@/lib/auth";
import { DEFAULT_SETTINGS, saveUserSettings } from "@/lib/settings";
import { fail, isSameOrigin, json } from "@/lib/api";
import { clientIp, rateLimit } from "@/lib/rate-limit";
import {
  REFERRAL_COOKIE,
  attributeSignup,
  clientIpHash,
  ensureAffiliate,
} from "@/lib/affiliate";
import {
  SUPABASE_MANAGED,
  SupabaseAuthError,
  SupabaseUser,
  signUpWithPassword,
  supabaseConfigured,
} from "@/lib/supabase-auth";

const COMMON_PASSWORDS = new Set([
  "password",
  "password1",
  "12345678",
  "qwerty123",
  "letmein1",
  "welcome1",
]);

function passwordStrong(password: string): string | null {
  if (password.length < 8) return "Password must be at least 8 characters.";
  if (!/[A-Z]/.test(password)) return "Password must include an uppercase letter.";
  if (!/[a-z]/.test(password)) return "Password must include a lowercase letter.";
  if (!/[0-9]/.test(password)) return "Password must include a number.";
  if (!/[!@#$%^&*()_+\-=\[\]{};':"\\|,.<>/?`~]/.test(password))
    return "Password must include a special character.";
  if (COMMON_PASSWORDS.has(password.toLowerCase())) return "That password is too common. Choose another.";
  return null;
}

export async function POST(req: Request) {
  if (!isSameOrigin(req)) return fail("Cross-origin request rejected.", 403);
  const limit = rateLimit(`signup:${clientIp(req)}`, 10, 15 * 60_000);
  if (!limit.ok) return fail("Too many sign-up attempts. Try again later.", 429);

  let body: { email?: string; password?: string; name?: string; confirmPassword?: string; acceptedTerms?: boolean };
  try {
    body = await req.json();
  } catch {
    return fail("Invalid request body.");
  }
  const email = String(body.email ?? "").trim().toLowerCase();
  const password = String(body.password ?? "");
  const confirmPassword = String(body.confirmPassword ?? "");
  const name = String(body.name ?? "").trim().slice(0, 80);
  const acceptedTerms = body.acceptedTerms === true;

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return fail("Enter a valid email address.");
  const strengthError = passwordStrong(password);
  if (strengthError) return fail(strengthError);
  if (password.length > 200) return fail("Password is too long.");
  if (password !== confirmPassword) return fail("Passwords do not match.");
  if (!acceptedTerms) return fail("You must accept the Terms of Service and Privacy Policy.");

  if (!supabaseConfigured()) {
    return fail("Sign-up is not configured on this server.", 503);
  }

  const db = getDb();
  const exists = db.prepare("SELECT id FROM users WHERE email = ?").get(email) as
    | { id: string }
    | undefined;
  if (exists) {
    const google = db
      .prepare("SELECT id FROM oauth_accounts WHERE user_id = ? AND provider = 'google'")
      .get(exists.id);
    return fail(
      google
        ? "An account with that email already exists. Use Continue with Google to sign in."
        : "An account with that email already exists. Sign in instead.",
      409,
    );
  }

  const displayName = name || email.split("@")[0];

  let authUser: SupabaseUser;
  try {
    authUser = await signUpWithPassword(email, password);
  } catch (error) {
    if (error instanceof SupabaseAuthError) {
      if (error.status === 409 || error.status === 422) {
        return fail("An account with that email already exists. Sign in instead.", 409);
      }
      if (error.status === 400) return fail("Enter a valid email address and password.");
      console.error("[supabase-auth] sign-up failed:", error.message);
    } else {
      console.error("[supabase-auth] sign-up failed:", error);
    }
    return fail("Could not create the account right now. Try again shortly.", 503);
  }

  const id = authUser.id;
  try {
    db.prepare(
      "INSERT INTO users (id, email, name, password_hash, email_verified, plan, signup_ip_hash, created_at) VALUES (?, ?, ?, ?, 0, 'free', ?, ?)",
    ).run(id, email, displayName, SUPABASE_MANAGED, clientIpHash(req), now());
  } catch (error) {
    console.error("[supabase-auth] local user insert failed:", error);
    return fail("An account with that email already exists. Sign in instead.", 409);
  }
  ensureSubscription(id);
  saveUserSettings(id, { ...DEFAULT_SETTINGS });
  ensureAffiliate(id);
  const refCode = (await cookies()).get(REFERRAL_COOKIE)?.value;
  if (refCode) attributeSignup(id, refCode, req);

  return json({ needsVerification: true, email }, 201);
}