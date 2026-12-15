"use client";

import { InfoTip } from "@/components/InfoTip";

/** The ⓘ beside a scoring run's progress: everything that isn't "how far". */
export function ScoreDetailsTip({ details }: { details: string[] | null }) {
  if (!details || details.length === 0) return null;
  return (
    <InfoTip label="Scoring details">
      <span className="flex flex-col gap-0.5 tabular-nums">
        {details.map((line) => (
          <span key={line}>{line}</span>
        ))}
      </span>
    </InfoTip>
  );
}
