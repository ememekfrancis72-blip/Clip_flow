export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { getDb } = await import("./lib/db");
  // Opening the database runs the full schema + admin table initialisation.
  getDb();
}
