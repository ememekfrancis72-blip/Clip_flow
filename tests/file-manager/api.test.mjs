// File Manager API test against the isolated /tmp/fmtest database + storage.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const BASE = "http://127.0.0.1:3002";
const STORAGE = "/tmp/fmtest/storage";
const db = new DatabaseSync("/tmp/fmtest/clipflow.db");
const enc = (key) => Buffer.from(key, "utf8").toString("base64url");
let passed = 0;
function ok(name) {
  passed += 1;
  console.log("PASS", name);
}

async function api(token, urlPath, opts = {}) {
  const headers = { Cookie: `clipflow_session=${token}`, Origin: BASE, ...(opts.headers || {}) };
  let body = opts.body;
  if (body !== undefined && !(body instanceof FormData) && typeof body !== "string") {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(body);
  }
  const res = await fetch(BASE + urlPath, { method: opts.method || "GET", headers, body });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* not json */
  }
  return { status: res.status, json, text, headers: res.headers };
}
const bulk = (token, payload) => api(token, "/api/files/bulk", { method: "POST", body: payload });
const listA = async (project) => (await api("token-a", `/api/files${project ? `?project=${project}` : ""}`)).json;
const byKey = (list, key) => list.files.find((f) => f.id === enc(key));
const exists = (key) => fs.existsSync(path.join(STORAGE, key));

// 1. Initial listing for user A.
let a = await api("token-a", "/api/files");
assert.equal(a.status, 200);
assert.equal(a.json.files.length, 15, "A sees 15 own files");
assert.equal(a.json.allCount, 15);
assert.equal(a.json.storage.fileCount, 15);
assert.equal(a.json.storage.folderCount, 0);
assert.equal(a.json.trash.length, 0);
assert.ok(!a.json.files.some((f) => f.id === enc("uploads/user-b/pb1/source.mp4")), "B file not listed for A");
assert.equal(byKey(a.json, "uploads/user-a/p2/source.mp4").protected, true, "active project source is protected");
assert.match(byKey(a.json, "work/p2/audio.flac").protectedReason, /temp|job/i);
assert.equal(byKey(a.json, "uploads/user-a/p1/source.mp4").protected, false, "completed project source is deletable");
assert.equal(byKey(a.json, "clips/user-a/c1.mp4").role, "clip");
assert.equal(byKey(a.json, "clips/user-a/c1.mp4").linked, true);
assert.equal(byKey(a.json, "clips/user-a/c1.mp4").previewable, true);
assert.ok(byKey(a.json, "clips/user-a/c1.mp4").previewUrl.includes("sig="));
assert.ok(byKey(a.json, "clips/user-a/c1.mp4").downloadUrl.includes("dl="));
ok("listing, ownership and protection flags");

// 2. Signed media preview URL works.
const previewRes = await fetch(BASE + byKey(a.json, "files/user-a/dup1/data.txt").previewUrl);
assert.equal(previewRes.status, 200);
assert.match(previewRes.headers.get("content-type") || "", /text\/plain/);
const videoPreview = await fetch(BASE + byKey(a.json, "clips/user-a/c1.mp4").previewUrl);
assert.equal(videoPreview.status, 200);
assert.match(videoPreview.headers.get("content-type") || "", /video\/mp4/);
ok("preview/download signed URLs serve files");

// 3. Folders: create, duplicate name, rename.
let r = await api("token-a", "/api/file-folders", { method: "POST", body: { name: "Clips" } });
assert.equal(r.status, 201);
const folderId = r.json.folder.id;
r = await api("token-a", "/api/file-folders", { method: "POST", body: { name: "clips" } });
assert.equal(r.status, 409, "duplicate folder name rejected (case-insensitive)");
r = await api("token-a", `/api/file-folders/${folderId}`, { method: "PATCH", body: { name: "Highlights" } });
assert.equal(r.status, 200);
assert.equal(r.json.folder.name, "Highlights");
ok("folder create, duplicate guard and rename");

// 4. Move file into folder; folder counts update.
r = await bulk("token-a", { action: "move", ids: [enc("clips/user-a/c1.mp4")], folderId });
assert.equal(r.json.ok, 1);
a = await listA();
assert.equal(byKey(a, "clips/user-a/c1.mp4").folderId, folderId);
assert.equal(a.folders.find((f) => f.id === folderId).fileCount, 1);
ok("move file between folders");

// 5. Rename file (display name only; storage key + DB reference stay).
r = await bulk("token-a", { action: "rename", ids: [enc("clips/user-a/c1.mp4")], name: "New Hook Name.mp4" });
assert.equal(r.json.ok, 1);
assert.equal(byKey(await listA(), "clips/user-a/c1.mp4").name, "New Hook Name.mp4");
assert.equal(db.prepare("SELECT video_key FROM clips WHERE id='c1'").get().video_key, "clips/user-a/c1.mp4");
assert.ok(exists("clips/user-a/c1.mp4"));
ok("rename file keeps storage and DB in sync");

// 6. Upload (multipart) into the folder.
const form = new FormData();
form.append("files", new Blob(["hello upload data ".repeat(20)], { type: "text/plain" }), "notes.txt");
form.append("folderId", folderId);
r = await api("token-a", "/api/files", { method: "POST", body: form });
assert.equal(r.status, 201, JSON.stringify(r.json));
assert.equal(r.json.uploaded.length, 1);
const uploadedId = r.json.uploaded[0].id;
a = await listA();
const uploaded = a.files.find((f) => f.id === uploadedId);
assert.ok(uploaded && uploaded.name === "notes.txt" && uploaded.folderId === folderId);
assert.equal(a.files.length, 16);
assert.equal(a.folders.find((f) => f.id === folderId).fileCount, 2);
const uploadKey = Buffer.from(uploadedId, "base64url").toString("utf8");
assert.ok(uploadKey.startsWith("files/user-a/") && exists(uploadKey));
ok("upload stores file and metadata");

// 7. Duplicate upload.
r = await bulk("token-a", { action: "duplicate", ids: [uploadedId] });
assert.equal(r.json.ok, 1);
assert.equal(r.json.created.length, 1);
a = await listA();
const dupItem = a.files.find((f) => f.id === r.json.created[0].id);
assert.ok(dupItem && dupItem.name === "notes (copy).txt");
const dupKey = Buffer.from(dupItem.id, "base64url").toString("utf8");
assert.ok(exists(dupKey) && exists(uploadKey));
assert.equal(fs.statSync(path.join(STORAGE, dupKey)).size, fs.statSync(path.join(STORAGE, uploadKey)).size);
ok("duplicate copies bytes and creates a new entry");

// 8. Cleanup suggestions.
let c = await api("token-a", "/api/files/cleanup");
assert.equal(c.status, 200);
const cat = c.json.categories;
const ids = (section) => cat[section].map((e) => e.file.id);
assert.ok(ids("temporary").includes(enc("work/p2/audio.flac")));
assert.ok(ids("temporary").includes(enc("work/p3/parts/part-0")));
assert.ok(cat.temporary.find((e) => e.file.id === enc("work/p2/audio.flac")).file.protected, "active work file protected in cleanup");
assert.ok(ids("abandoned").includes(enc("uploads/user-a/p3/source.mp4")));
assert.ok(ids("unused").includes(enc("brand/user-a/logo.png")));
assert.ok(ids("unused").includes(enc("exports/user-a/old-export.zip")));
assert.ok(ids("unlinked").includes(enc("clips/user-a/orphan-clip.mp4")));
assert.ok(ids("unlinked").includes(enc("thumbs/user-a/dead-project/cover.jpg")));
assert.ok(ids("duplicates").includes(enc("files/user-a/dup2/data-copy.txt")));
assert.ok(!ids("duplicates").includes(enc("files/user-a/dup1/data.txt")), "original is kept");
assert.ok(ids("duplicates").includes(dupItem.id));
assert.ok(c.json.reclaimableBytes > 0);
ok("cleanup categories (unused, duplicates, temp, abandoned, unlinked)");

// 9. Trash linked clip -> DB reference cleared, file in trash; restore -> back.
r = await bulk("token-a", { action: "trash", ids: [enc("clips/user-a/c1.mp4")] });
assert.equal(r.json.ok, 1);
assert.equal(db.prepare("SELECT video_key FROM clips WHERE id='c1'").get().video_key, null, "clip reference cleared");
assert.ok(!exists("clips/user-a/c1.mp4"));
a = await listA();
assert.equal(a.trash.length, 1);
const trashId = a.trash[0].id;
assert.ok(Buffer.from(trashId, "base64url").toString("utf8").startsWith("trash/user-a/"));
r = await bulk("token-a", { action: "restore", ids: [trashId] });
assert.equal(r.json.ok, 1, JSON.stringify(r.json));
assert.equal(db.prepare("SELECT video_key FROM clips WHERE id='c1'").get().video_key, "clips/user-a/c1.mp4", "clip reference restored");
assert.ok(exists("clips/user-a/c1.mp4"));
a = await listA();
assert.equal(byKey(a, "clips/user-a/c1.mp4").name, "New Hook Name.mp4");
ok("trash and restore keep DB references and files in sync");

// 10. Protected files cannot be deleted.
r = await bulk("token-a", { action: "trash", ids: [enc("uploads/user-a/p2/source.mp4"), enc("work/p2/audio.flac")] });
assert.equal(r.json.ok, 0);
assert.equal(r.json.failed, 2);
assert.match(r.json.results[0].error, /processed|job/i);
assert.ok(exists("uploads/user-a/p2/source.mp4") && exists("work/p2/audio.flac"));
assert.equal(db.prepare("SELECT original_video_key FROM projects WHERE id='p2'").get().original_video_key, "uploads/user-a/p2/source.mp4");
ok("protected processing files are refused");

// 11. Trash project cover clears projects.thumbnail_key; restore puts it back.
r = await bulk("token-a", { action: "trash", ids: [enc("thumbs/user-a/p1/cover.jpg")] });
assert.equal(r.json.ok, 1);
assert.equal(db.prepare("SELECT thumbnail_key FROM projects WHERE id='p1'").get().thumbnail_key, null);
a = await listA();
const coverTrash = a.trash.find((t) => t.originalName === "Alpha Launch Video - cover.jpg" || t.name.includes("cover"));
assert.ok(coverTrash, "cover listed in trash");
r = await bulk("token-a", { action: "restore", ids: [coverTrash.id] });
assert.equal(r.json.ok, 1);
assert.equal(db.prepare("SELECT thumbnail_key FROM projects WHERE id='p1'").get().thumbnail_key, "thumbs/user-a/p1/cover.jpg");
ok("cover trash clears and restore returns project thumbnail reference");

// 12. Permanent delete only from trash.
r = await bulk("token-a", { action: "delete", ids: [enc("files/user-a/dup1/data.txt")] });
assert.equal(r.json.ok, 0);
assert.match(r.json.results[0].error, /trash/i);
assert.ok(exists("files/user-a/dup1/data.txt"));
r = await bulk("token-a", { action: "trash", ids: [enc("files/user-a/dup2/data-copy.txt")] });
assert.equal(r.json.ok, 1);
a = await listA();
const dupTrash = a.trash.find((t) => t.name === "data-copy.txt");
r = await bulk("token-a", { action: "delete", ids: [dupTrash.id] });
assert.equal(r.json.ok, 1);
assert.ok(!exists("files/user-a/dup2/data-copy.txt"));
assert.equal(db.prepare("SELECT COUNT(*) n FROM fm_files WHERE storage_key LIKE ?").get("%data-copy%").n, 0);
ok("permanent delete only works from trash and removes file + row");

// 13. Folder delete keeps files, moves them to root.
r = await api("token-a", `/api/file-folders/${folderId}`, { method: "DELETE" });
assert.equal(r.status, 200);
assert.ok(r.json.movedToRoot >= 1);
a = await listA();
assert.ok(exists("clips/user-a/c1.mp4") && exists(uploadKey));
assert.equal(byKey(a, "clips/user-a/c1.mp4").folderId, null);
assert.equal(a.folders.length, 0);
ok("folder delete moves contents to root without deleting files");

// 14. Clear project (bulk trash of all unprotected project files) + partial filter.
a = await listA("p1");
assert.equal(a.files.length, 4, "project p1 has 4 files");
r = await bulk("token-a", { action: "trash", ids: a.files.map((f) => f.id) });
assert.equal(r.json.ok, 4);
const p1 = db.prepare("SELECT original_video_key, thumbnail_key FROM projects WHERE id='p1'").get();
assert.equal(p1.original_video_key, null);
assert.equal(p1.thumbnail_key, null);
assert.equal(db.prepare("SELECT video_key, thumbnail_key FROM clips WHERE id='c1'").get().video_key, null);
a = await listA();
const p1Trash = a.trash.filter((t) => t.projectId === "p1");
assert.equal(p1Trash.length, 4);
r = await bulk("token-a", { action: "restore", ids: p1Trash.map((t) => t.id) });
assert.equal(r.json.ok, 4);
assert.ok(exists("uploads/user-a/p1/source.mp4") && exists("clips/user-a/c1.mp4"));
assert.equal(db.prepare("SELECT original_video_key FROM projects WHERE id='p1'").get().original_video_key, "uploads/user-a/p1/source.mp4");
ok("clear project moves files to trash and restore works");

// 15. Cross-user protection.
let b = await api("token-b", "/api/files");
assert.equal(b.status, 200);
assert.equal(b.json.files.length, 1);
assert.ok(b.json.files[0].id === enc("uploads/user-b/pb1/source.mp4"));
const aSourceId = enc("uploads/user-a/p1/source.mp4");
for (const payload of [
  { action: "trash", ids: [aSourceId] },
  { action: "duplicate", ids: [aSourceId] },
  { action: "rename", ids: [aSourceId], name: "hacked.mp4" },
  { action: "move", ids: [aSourceId], folderId: null },
]) {
  const res = await bulk("token-b", payload);
  assert.equal(res.status, 200);
  assert.equal(res.json.ok, 0, `B cannot ${payload.action} A file`);
  assert.match(res.json.results[0].error, /access/i);
}
assert.ok(exists("uploads/user-a/p1/source.mp4"));
assert.equal(db.prepare("SELECT original_video_key FROM projects WHERE id='p1'").get().original_video_key, "uploads/user-a/p1/source.mp4");
// B cannot rename or delete A's folder.
const folderRes = await api("token-a", "/api/file-folders", { method: "POST", body: { name: "A Private Folder" } });
const aFolder = folderRes.json.folder.id;
r = await api("token-b", `/api/file-folders/${aFolder}`, { method: "PATCH", body: { name: "pwned" } });
assert.equal(r.status, 404);
r = await api("token-b", `/api/file-folders/${aFolder}`, { method: "DELETE" });
assert.equal(r.status, 404);
// B cannot permanently delete A's trash.
r = await bulk("token-a", { action: "trash", ids: [enc("brand/user-a/logo.png")] });
a = await listA();
const aTrashId = a.trash.find((t) => t.name === "Brand logo.png").id;
r = await bulk("token-b", { action: "delete", ids: [aTrashId] });
assert.equal(r.json.ok, 0);
assert.ok(exists("brand/user-a/logo.png") === false, "file is still in trash, not deleted");
const stillThere = fs.readdirSync(path.join(STORAGE, "trash", "user-a"), { recursive: true }).some((p) => String(p).endsWith("Brand logo.png"));
assert.ok(stillThere, "A's trashed file still exists");
// Unauthenticated.
r = await api("bad-token", "/api/files");
assert.equal(r.status, 401);
ok("cross-user access protection and auth checks");

// 16. Storage totals update after trash + permanent delete.
a = await listA();
assert.equal(a.storage.trashCount, a.trash.length);
assert.ok(a.storage.trashBytes > 0);
assert.ok(a.storage.byType.length > 0);
assert.ok(a.storage.largest.length > 0);
assert.ok(a.storage.availableBytes === null || a.storage.availableBytes > 0);
ok("storage totals, by-type and largest-file info");

console.log(`\nALL ${passed} CHECKS PASSED`);
