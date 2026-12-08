/** Browser-safe messages for failures reported by the Google sign-in routes. */
export const AUTH_ERRORS: Record<string, string> = {
  google_unconfigured:
    "Google sign-in is not configured on this server yet. Add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET, then try again.",
  google_denied: "Google sign-in was cancelled. You can try again or use your email and password.",
  google_state:
    "That Google sign-in link expired or came from another browser. Please start the sign-in again.",
  google_failed: "Google could not complete the sign-in. Please try again in a moment.",
  rate_limited: "Too many sign-in attempts. Wait a few minutes and try again.",
  oauth_email_exists:
    "An account with this email already exists. Sign in with your password, or use Continue with Google with that same address.",
};

export function authErrorMessage(code: string | undefined | null): string | null {
  if (!code) return null;
  return AUTH_ERRORS[code] ?? "Sign-in could not be completed. Please try again.";
}
