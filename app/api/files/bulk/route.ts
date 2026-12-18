import { getCurrentUser } from "@/lib/auth";
import { fail, isSameOrigin, json } from "@/lib/api";
import {
  FmError,
  deletePermanently,
  duplicateFiles,
  moveFiles,
  renameFile,
  restoreFiles,
  trashFiles,
  type OpResult,
} from "@/lib/file-manager";

const ACTIONS = ["trash", "restore", "delete", "move", "duplicate", "rename"] as const;
type Action = (typeof ACTIONS)[number];

export async function POST(req: Request) {
  if (!isSameOrigin(req)) return fail("Cross-origin request rejected.", 403);
  const user = await getCurrentUser();
  if (!user) return fail("Unauthorized", 401);

  const body = (await req.json().catch(() => null)) as
    | { action?: string; ids?: unknown; folderId?: string | null; name?: string }
    | null;
  if (!body || !ACTIONS.includes(body.action as Action)) return fail("Unknown file action.");
  const action = body.action as Action;
  const ids = Array.isArray(body.ids)
    ? [...new Set(body.ids.filter((id): id is string => typeof id === "string" && id.length > 0 && id.length < 2048))]
    : [];
  if (!ids.length) return fail("Select at least one file.");
  if (ids.length > 200) return fail("Select at most 200 files at once.");

  try {
    let results: OpResult[];
    let created: Array<{ id: string; name: string }> | undefined;
    switch (action) {
      case "trash":
        results = trashFiles(user.id, ids).results;
        break;
      case "restore":
        results = restoreFiles(user.id, ids).results;
        break;
      case "delete":
        results = deletePermanently(user.id, ids).results;
        break;
      case "move":
        results = moveFiles(user.id, ids, body.folderId ? String(body.folderId) : null).results;
        break;
      case "duplicate": {
        const out = duplicateFiles(user.id, ids);
        results = out.results;
        created = out.created;
        break;
      }
      case "rename": {
        if (ids.length !== 1) return fail("Rename one file at a time.");
        results = [renameFile(user.id, ids[0], String(body.name ?? "")).result];
        break;
      }
    }
    const ok = results!.filter((r) => r.ok).length;
    return json({ ok, failed: results!.length - ok, results, created: created ?? [] });
  } catch (error) {
    if (error instanceof FmError) return fail(error.message, error.status);
    return fail("The file operation failed. Nothing else was changed. Try again.", 500);
  }
}
