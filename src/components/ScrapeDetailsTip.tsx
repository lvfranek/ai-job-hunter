"use client";

import { Info } from "@phosphor-icons/react/dist/ssr";
import { InfoTip } from "@/components/InfoTip";
import { summarizeScrape, type LastScrape } from "@/lib/scrape-summary";

const TONE_CLASS = {
  ok: "text-text-faint hover:text-text aria-expanded:text-text",
  warn: "text-amber-600 hover:text-amber-700 aria-expanded:text-amber-700",
  error: "text-rose-600 hover:text-rose-700 aria-expanded:text-rose-700",
} as const;

/**
 * The ⓘ beside "Scrape now": when the last scrape ran and what each board
 * brought in. Turns red when it broke off, with the reason inside.
 */
export function ScrapeDetailsTip({
  last,
  startError,
}: {
  last: LastScrape | null;
  startError: string | null;
}) {
  const { tone, lines } = summarizeScrape(last, startError);
  const [headline, ...rest] = lines;
  return (
    <InfoTip
      label={tone === "error" ? "Scrape aborted — details" : "Scrape details"}
      icon={<Info size={16} weight={tone === "ok" ? "regular" : "fill"} />}
      className={TONE_CLASS[tone]}
    >
      <span className="flex flex-col gap-0.5 tabular-nums">
        <span className="font-medium">{headline}</span>
        {rest.map((line, i) => (
          <span key={i}>{line}</span>
        ))}
      </span>
    </InfoTip>
  );
}
