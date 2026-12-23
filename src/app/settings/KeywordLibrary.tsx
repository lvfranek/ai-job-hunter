"use client";

import { useState } from "react";
import { Check, Plus, Trash, X } from "@phosphor-icons/react/dist/ssr";
import { FieldGroup, textInputClass } from "@/components/form";
import { buttonSecondary, Select } from "@/components/controls";
import { fmtNumber, verdictInfo } from "@/components/stats/ui";
import {
  buildLibrary,
  sameKeywordSet,
  summarizePack,
  type KeywordPack,
} from "@/lib/keyword-library";
import {
  KEYWORD_SLOTS,
  normalizeKeyword,
  type KeywordStat,
  type Verdict,
} from "@/lib/keyword-stats";

const LIBRARY_PREVIEW = 12;
const VERDICTS: Verdict[] = ["strong", "solid", "redundant", "weak", "new"];

const pad = (list: string[]) => Array.from({ length: KEYWORD_SLOTS }, (_, i) => list[i] ?? "");

/** Verdict pill plus good matches per search; "Untested" when it never ran. */
export function StrengthPill({
  stat,
  compact = false,
}: {
  stat: KeywordStat | null;
  compact?: boolean;
}) {
  const searched = (stat?.searches ?? 0) > 0;
  const info = stat ? verdictInfo[stat.verdict] : verdictInfo.new;
  const label = searched ? info.label : "Untested";
  const title = searched
    ? `${info.explain} ${fmtNumber(stat?.goodPerSearch ?? null, 1)} good matches per search, ${stat?.jobs ?? 0} jobs from ${stat?.searches ?? 0} searches.`
    : "Never scraped yet — its strength shows after a few scrapes.";
  return (
    <span title={title} className="inline-flex shrink-0 items-center gap-1.5">
      <span
        className={`inline-flex items-center rounded-full border px-2 py-px text-[11px] font-medium ${info.className}`}
      >
        {label}
      </span>
      {!compact && searched && stat?.goodPerSearch != null && (
        <span className="text-[11px] tabular-nums text-text-faint">
          {fmtNumber(stat.goodPerSearch, 1)} good+/search
        </span>
      )}
    </span>
  );
}

export function KeywordLibrary({
  ready,
  active,
  onActiveChange,
  library,
  onLibraryChange,
  packs,
  onPacksChange,
  stats,
}: {
  /** False until migration 041 is applied. */
  ready: boolean;
  /** The keyword fields, padded to KEYWORD_SLOTS. */
  active: string[];
  onActiveChange: (next: string[]) => void;
  library: string[];
  onLibraryChange: (next: string[]) => void;
  packs: KeywordPack[];
  onPacksChange: (next: KeywordPack[]) => void;
  stats: KeywordStat[];
}) {
  const [newKeyword, setNewKeyword] = useState("");
  const [packName, setPackName] = useState("");
  const [showAll, setShowAll] = useState(false);

  if (!ready) {
    return (
      <p className="rounded-xl border border-amber-300 bg-amber-100 px-3.5 py-2 text-[12px] text-amber-800">
        Keyword packs and the keyword library need migration <code>041_keyword_library.sql</code> —
        run it in the Supabase SQL editor, then reload.
      </p>
    );
  }

  const filled = active.map((k) => k.trim()).filter(Boolean);
  const statByKey = new Map(stats.map((s) => [normalizeKeyword(s.keyword), s]));
  const statOf = (keyword: string) => statByKey.get(normalizeKeyword(keyword)) ?? null;
  const entries = buildLibrary(library, filled, stats);
  const visible = showAll ? entries : entries.slice(0, LIBRARY_PREVIEW);
  // Weakest first — the natural ones to swap out.
  const swapTargets = [...filled].sort((a, b) => {
    const order: Record<Verdict, number> = { weak: 0, redundant: 1, new: 2, solid: 3, strong: 4 };
    return (
      order[statOf(a)?.verdict ?? "new"] - order[statOf(b)?.verdict ?? "new"] ||
      (statOf(a)?.goodPerSearch ?? 0) - (statOf(b)?.goodPerSearch ?? 0)
    );
  });

  function addToSearch(keyword: string) {
    onActiveChange(pad([...filled, keyword]));
  }

  function swap(incoming: string, outgoing: string) {
    onActiveChange(
      active.map((k) => (normalizeKeyword(k) === normalizeKeyword(outgoing) ? incoming : k)),
    );
  }

  function addToLibrary() {
    const keyword = newKeyword.trim().replace(/\s+/g, " ");
    if (!keyword) return;
    if (!entries.some((e) => normalizeKeyword(e.keyword) === normalizeKeyword(keyword))) {
      onLibraryChange([...library, keyword]);
    }
    setNewKeyword("");
  }

  const existingPack = packs.find((p) => p.name.toLowerCase() === packName.trim().toLowerCase());

  function savePack() {
    const name = packName.trim();
    if (!name || filled.length === 0) return;
    const pack = { name, keywords: filled };
    onPacksChange(
      existingPack ? packs.map((p) => (p === existingPack ? pack : p)) : [...packs, pack],
    );
    setPackName("");
  }

  return (
    <>
      <FieldGroup
        legend="Keyword packs"
        hint={
          <p>
            A pack fills all keyword fields at once. Strength per keyword comes from your scrape
            history (good matches per search); a pack shows the average over its rated keywords.
          </p>
        }
      >
        <div className="space-y-2">
          {packs.length === 0 && (
            <p className="text-[12px] text-text-faint">
              No packs yet — save your current keywords as one below.
            </p>
          )}
          {packs.map((pack) => {
            const summary = summarizePack(pack, stats);
            const inUse = sameKeywordSet(pack.keywords, filled);
            return (
              <div
                key={pack.name}
                className={`rounded-xl border px-3 py-2.5 ${inUse ? "border-primary/50 bg-surface-2" : "border-border"}`}
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[13px] font-medium text-text">{pack.name}</span>
                  <span className="text-[11px] tabular-nums text-text-faint">
                    {summary.avgGoodPerSearch != null
                      ? `Ø ${fmtNumber(summary.avgGoodPerSearch, 1)} good+/search`
                      : "not rated yet"}
                    {" · "}
                    {VERDICTS.filter((v) => summary.counts[v] > 0)
                      .map((v) => `${summary.counts[v]} ${verdictInfo[v].label.toLowerCase()}`)
                      .join(", ")}
                  </span>
                  <span className="ml-auto flex items-center gap-1.5">
                    {inUse ? (
                      <span className="inline-flex items-center gap-1 text-[12px] text-text-muted">
                        <Check size={13} weight="bold" /> In use
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => onActiveChange(pad(pack.keywords))}
                        className={`${buttonSecondary} h-7! text-[12px]!`}
                      >
                        Use pack
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => onPacksChange(packs.filter((p) => p !== pack))}
                      aria-label={`Delete pack ${pack.name}`}
                      title="Delete pack"
                      className="inline-flex size-7 items-center justify-center rounded-lg text-text-faint transition-colors hover:bg-surface-hover hover:text-text"
                    >
                      <Trash size={14} />
                    </button>
                  </span>
                </div>
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {pack.keywords.map((keyword) => (
                    <span
                      key={keyword}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface px-2 py-0.5 text-[12px] text-text"
                    >
                      {keyword}
                      <StrengthPill stat={statOf(keyword)} compact />
                    </span>
                  ))}
                </div>
              </div>
            );
          })}
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <input
              value={packName}
              onChange={(e) => setPackName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  savePack();
                }
              }}
              placeholder="Pack name, e.g. Pack 5"
              aria-label="New pack name"
              maxLength={40}
              className={`${textInputClass} max-w-60`}
            />
            <button
              type="button"
              onClick={savePack}
              disabled={!packName.trim() || filled.length === 0}
              className={buttonSecondary}
            >
              <Plus size={14} weight="bold" />
              {existingPack ? "Update pack with current keywords" : "Save current keywords as pack"}
            </button>
          </div>
        </div>
      </FieldGroup>

      <FieldGroup
        legend="Keyword library"
        hint={
          <p>
            Every keyword you&apos;ve collected, best first. Swap one into the search with a click;
            changes apply from the next scrape after you save.
          </p>
        }
      >
        <ul className="divide-y divide-border rounded-xl border border-border">
          {visible.map((entry) => (
            <li
              key={entry.keyword}
              className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2"
            >
              <span className="min-w-0 flex-1 truncate text-[13px] text-text">{entry.keyword}</span>
              <StrengthPill stat={entry.stat} />
              {entry.hasHistory && (
                <span className="text-[11px] tabular-nums text-text-faint max-sm:hidden">
                  {entry.stat?.jobs ?? 0} jobs · {entry.stat?.searches ?? 0} searches
                </span>
              )}
              <span className="flex items-center gap-1.5">
                {entry.active ? (
                  <span className="inline-flex items-center gap-1 text-[12px] text-text-muted">
                    <Check size={13} weight="bold" /> In search
                  </span>
                ) : filled.length < KEYWORD_SLOTS ? (
                  <button
                    type="button"
                    onClick={() => addToSearch(entry.keyword)}
                    className={`${buttonSecondary} h-7! text-[12px]!`}
                  >
                    <Plus size={12} weight="bold" /> Add
                  </button>
                ) : (
                  <Select
                    value=""
                    onChange={(e) => e.target.value && swap(entry.keyword, e.target.value)}
                    aria-label={`Swap ${entry.keyword} in for`}
                    small
                    className="w-40"
                  >
                    <option value="">Swap in for…</option>
                    {swapTargets.map((k) => (
                      <option key={k} value={k}>
                        {k} (
                        {(statOf(k)?.searches ?? 0) > 0
                          ? verdictInfo[statOf(k)!.verdict].label
                          : "Untested"}
                        )
                      </option>
                    ))}
                  </Select>
                )}
                {!entry.active && !entry.hasHistory && (
                  <button
                    type="button"
                    onClick={() =>
                      onLibraryChange(
                        library.filter(
                          (k) => normalizeKeyword(k) !== normalizeKeyword(entry.keyword),
                        ),
                      )
                    }
                    aria-label={`Remove ${entry.keyword} from the library`}
                    title="Remove from library"
                    className="inline-flex size-7 items-center justify-center rounded-lg text-text-faint transition-colors hover:bg-surface-hover hover:text-text"
                  >
                    <X size={14} />
                  </button>
                )}
              </span>
            </li>
          ))}
        </ul>
        {entries.length > LIBRARY_PREVIEW && (
          <button
            type="button"
            onClick={() => setShowAll((s) => !s)}
            className="mt-2 text-[12px] text-text-muted hover:text-text"
          >
            {showAll ? "Show fewer" : `Show all ${entries.length}`}
          </button>
        )}
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <input
            value={newKeyword}
            onChange={(e) => setNewKeyword(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                addToLibrary();
              }
            }}
            placeholder="New keyword, e.g. Solutions Engineer"
            aria-label="New keyword for the library"
            className={`${textInputClass} max-w-72`}
          />
          <button
            type="button"
            onClick={addToLibrary}
            disabled={!newKeyword.trim()}
            className={buttonSecondary}
          >
            <Plus size={14} weight="bold" /> Add to library
          </button>
        </div>
      </FieldGroup>
    </>
  );
}
