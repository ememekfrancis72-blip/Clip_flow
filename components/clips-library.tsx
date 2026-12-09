"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Film, Plus, Search, SlidersHorizontal } from "lucide-react";
import { ClipGrid, type ClipData } from "./clip-grid";
import { EmptyState, Spinner } from "./ui";
import { useToast } from "./toast";

type Sort = "recent" | "score" | "shortest" | "longest";

const SORTS: Array<{ id: Sort; label: string }> = [
  { id: "recent", label: "Recently generated" },
  { id: "score", label: "Highest scoring" },
  { id: "shortest", label: "Shortest first" },
  { id: "longest", label: "Longest first" },
];

const PAGE_SIZE = 48;

export function ClipsLibrary() {
  const toast = useToast();
  const [clips, setClips] = useState<ClipData[] | null>(null);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<Sort>("recent");
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [total, setTotal] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    async (search: string, order: Sort, offset = 0) => {
      if (offset === 0) setLoading(true);
      else setLoadingMore(true);
      try {
        const params = new URLSearchParams({ sort: order, limit: String(PAGE_SIZE), offset: String(offset) });
        if (search.trim()) params.set("q", search.trim());
        const res = await fetch(`/api/clips?${params}`, { cache: "no-store" });
        const data = (await res.json().catch(() => ({}))) as {
          clips?: ClipData[];
          total?: number;
          hasMore?: boolean;
          error?: string;
        };
        if (!res.ok) throw new Error(data.error || "Could not load clips.");
        const incoming = data.clips ?? [];
        setClips((prev) => (offset === 0 ? incoming : [...(prev ?? []), ...incoming]));
        setTotal(data.total ?? incoming.length);
        setHasMore(Boolean(data.hasMore));
        setError(null);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Could not load clips.");
      } finally {
        setLoading(false);
        setLoadingMore(false);
      }
    },
    [],
  );

  useEffect(() => {
    const handle = setTimeout(() => void load(query, sort, 0), query ? 320 : 0);
    return () => clearTimeout(handle);
  }, [query, sort, load]);

  const totalCount = useMemo(() => total, [total]);

  return (
    <div className="mx-auto max-w-6xl space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="eyebrow">All clips</p>
          <h1 className="mt-2 text-2xl font-bold sm:text-3xl">Your clip library.</h1>
          <p className="mt-1 text-sm text-muted">
            {clips ? `${totalCount} clip${totalCount === 1 ? "" : "s"} across all projects` : "Loading clips…"}
          </p>
        </div>
        <Link href="/dashboard/create" className="btn btn-primary btn-sm">
          <Plus size={15} /> Create clips
        </Link>
      </div>

      <div className="card flex flex-col gap-2 p-3 sm:flex-row sm:items-center">
        <div className="relative flex-1">
          <Search size={15} className="absolute top-1/2 left-3 -translate-y-1/2 text-muted" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search titles, transcripts or projects…"
            className="input pl-9"
            aria-label="Search clips"
          />
        </div>
        <div className="flex items-center gap-2">
          <SlidersHorizontal size={15} className="hidden text-muted sm:block" />
          <select
            value={sort}
            onChange={(e) => setSort(e.target.value as Sort)}
            className="select sm:w-56"
            aria-label="Sort clips"
          >
            {SORTS.map((option) => (
              <option key={option.id} value={option.id}>{option.label}</option>
            ))}
          </select>
          {loading && <Spinner />}
        </div>
      </div>

      {error && (
        <div className="card border-red-400/30 p-4 text-sm text-red-200">{error}</div>
      )}

      {clips === null ? (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4">
          {Array.from({ length: 8 }).map((_, i) => (
            <div key={i} className="space-y-2">
              <div className="aspect-[9/16] skeleton" />
              <div className="h-3 w-2/3 skeleton" />
            </div>
          ))}
        </div>
      ) : clips.length === 0 ? (
        <EmptyState
          icon={<Film size={20} />}
          title={query ? "No clips match that search" : "Your library is empty"}
          description={
            query
              ? "Try a different title or transcript phrase, or clear the search."
              : "Generate your first clips and they will appear here, ready to edit and download."
          }
          action={
            query ? (
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => setQuery("")}>
                Clear search
              </button>
            ) : (
              <Link href="/dashboard/create" className="btn btn-primary btn-sm">
                <Plus size={15} /> Create clips
              </Link>
            )
          }
        />
      ) : (
        <>
          <ClipGrid
            clips={clips}
            showProject
            onDeleted={(id) => {
              setClips((prev) => (prev ? prev.filter((clip) => clip.id !== id) : prev));
              setTotal((prev) => Math.max(0, prev - 1));
              toast.push({ title: "Clip deleted", tone: "success" });
            }}
            onRegenerated={() => void load(query, sort, 0)}
          />
          {hasMore && (
            <div className="flex justify-center pt-2">
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={loadingMore}
                onClick={() => void load(query, sort, clips.length)}
              >
                {loadingMore ? <Spinner /> : null}
                {loadingMore ? "Loading…" : `Load more (${Math.max(0, totalCount - clips.length)} left)`}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
