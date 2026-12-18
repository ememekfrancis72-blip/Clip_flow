import { getDb, now, uid } from "./db";
import { ensureSubscription } from "./auth";
import { DEFAULT_SETTINGS, saveUserSettings } from "./settings";
import type { GoogleProfile } from "./oauth-google";
import type { UserRow } from "./types";

/** OAuth users have no password; this value can never match verifyPassword(). */
const NO_PASSWORD = "oauth$google$no-password";

export type GoogleUserResult = {
  userId: string;
  created: boolean;
  linkedToExisting: boolean;
};

/**
 * Resolves a verified Google profile to a ClipFlow user.
 *
 * - Existing Google link  -> sign in to that user.
 * - Verified email match  -> link Google to the existing account (no duplicate).
 * - Otherwise             -> create the account, profile row and subscription.
 *
 * Existing profile fields are never overwritten on later logins; blank ones
 * (name, avatar) are filled in once.
 */
export function findOrCreateGoogleUser(profile: GoogleProfile): GoogleUserResult {
  const db = getDb();

  const linked = db
    .prepare(
      "SELECT user_id FROM oauth_accounts WHERE provider = 'google' AND provider_account_id = ?",
    )
    .get(profile.sub) as { user_id: string } | undefined;

  if (linked) {
    const user = db.prepare("SELECT * FROM users WHERE id = ?").get(linked.user_id) as
      | UserRow
      | undefined;
    if (!user) {
      db.prepare("DELETE FROM oauth_accounts WHERE provider = 'google' AND provider_account_id = ?").run(
        profile.sub,
      );
      return createUser(profile);
    }
    fillBlankProfile(user, profile);
    return { userId: user.id, created: false, linkedToExisting: false };
  }

  const byEmail = db.prepare("SELECT * FROM users WHERE email = ?").get(profile.email) as
    | UserRow
    | undefined;

  if (byEmail) {
    db.prepare(
      "INSERT INTO oauth_accounts (id, user_id, provider, provider_account_id, created_at) VALUES (?, ?, 'google', ?, ?)",
    ).run(uid(), byEmail.id, profile.sub, now());
    db.prepare("UPDATE users SET email_verified = 1 WHERE id = ?").run(byEmail.id);
    fillBlankProfile(byEmail, profile);
    return { userId: byEmail.id, created: false, linkedToExisting: true };
  }

  return createUser(profile);
}

function createUser(profile: GoogleProfile): GoogleUserResult {
  const db = getDb();
  const id = uid();
  const name = profile.name || profile.email.split("@")[0];

  db.prepare(
    "INSERT INTO users (id, email, name, password_hash, avatar_url, email_verified, plan, created_at) VALUES (?, ?, ?, ?, ?, 1, 'free', ?)",
  ).run(id, profile.email, name, NO_PASSWORD, profile.picture, now());
  db.prepare(
    "INSERT INTO oauth_accounts (id, user_id, provider, provider_account_id, created_at) VALUES (?, ?, 'google', ?, ?)",
  ).run(uid(), id, profile.sub, now());
  ensureSubscription(id);
  saveUserSettings(id, { ...DEFAULT_SETTINGS });

  return { userId: id, created: true, linkedToExisting: false };
}

function fillBlankProfile(user: UserRow, profile: GoogleProfile) {
  const db = getDb();
  const name = user.name || profile.name || profile.email.split("@")[0];
  const avatar = user.avatar_url || profile.picture || "";
  if (name !== user.name || avatar !== user.avatar_url) {
    db.prepare("UPDATE users SET name = ?, avatar_url = ? WHERE id = ?").run(name, avatar, user.id);
  }
}

export function googleLinked(userId: string): boolean {
  return Boolean(
    getDb()
      .prepare("SELECT id FROM oauth_accounts WHERE user_id = ? AND provider = 'google'")
      .get(userId),
  );
}

export function hasPassword(userId: string): boolean {
  const row = getDb().prepare("SELECT password_hash FROM users WHERE id = ?").get(userId) as
    | { password_hash: string }
    | undefined;
  return Boolean(
    row &&
      (row.password_hash.startsWith("scrypt$") ||
        row.password_hash.startsWith("supabase$")),
  );
}

export { NO_PASSWORD };
