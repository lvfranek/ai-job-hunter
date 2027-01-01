"use client";

import { Checkbox } from "@/components/Checkbox";
import { Switch } from "@/components/controls";
import { CheckboxRow, Field, FieldGroup, SettingsSection, textInputClass } from "@/components/form";
import {
  activeProfiles,
  MAX_AGE_DAYS,
  MAX_APPLICATIONS,
  MAX_PACKS_PER_DAY,
  searchesPerDay,
  type AutomationData,
  type AutomationRun,
  type AutomationSettings,
} from "@/lib/automation";

const runLabels: Record<AutomationRun["status"], string> = {
  running: "Running",
  completed: "Completed",
  failed: "Failed",
};

const runDots: Record<AutomationRun["status"], string> = {
  running: "bg-amber-400",
  completed: "bg-emerald-500",
  failed: "bg-rose-400",
};

function LastRun({ run }: { run: AutomationRun | null }) {
  if (!run) return <p>No run yet.</p>;
  const written = run.applications.length;
  return (
    <>
      <p className="flex items-center gap-1.5 text-text-muted">
        <span className={`size-2 rounded-full ${runDots[run.status]}`} aria-hidden="true" />
        {run.run_date}: {runLabels[run.status]}
        {run.status === "running" && run.step ? ` (${run.step})` : ""}
      </p>
      <p>
        {run.jobs_stored} new jobs, {run.jobs_scored} scored, {written} application
        {written === 1 ? "" : "s"} written
      </p>
      {run.error && <p className="break-words text-rose-800">{run.error}</p>}
    </>
  );
}

/** The daily automation — one setup for all job profiles. Saved by the page's Save button. */
export function AutomationSection({
  data,
  onChange,
}: {
  data: AutomationData;
  onChange: (settings: AutomationSettings) => void;
}) {
  const { ready, settings, profiles, lastRun } = data;
  const set = (patch: Partial<AutomationSettings>) => onChange({ ...settings, ...patch });
  const chosen = activeProfiles(profiles, settings);

  // Empty means "all", so the last one can't be unticked.
  function toggleProfile(id: string) {
    const ids = chosen.map((p) => p.id);
    const next = ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id];
    if (next.length > 0) set({ profile_ids: next.length === profiles.length ? [] : next });
  }

  const number = (
    key: "packs_per_day" | "max_age_days" | "max_applications",
    min: number,
    max: number,
  ) => (
    <input
      id={`automation-${key}`}
      type="number"
      min={min}
      max={max}
      value={settings[key]}
      onChange={(e) => set({ [key]: Number(e.target.value) })}
      className={textInputClass}
    />
  );

  return (
    <SettingsSection
      title="Automation"
      description={
        <>
          <p>
            Once a day: scrape, score, pick the best jobs and write the applications. Nothing is
            sent — you apply yourself.
          </p>
          <p>Applies to all job profiles. Runs on your computer, so it has to be on.</p>
        </>
      }
    >
      {!ready ? (
        <p className="text-[13px] text-text-faint">
          Run migration 043_automation.sql in Supabase to use this.
        </p>
      ) : (
        <>
          <Switch checked={settings.enabled} onChange={(enabled) => set({ enabled })}>
            Run every day
          </Switch>

          <FieldGroup legend="Job profiles">
            <CheckboxRow>
              {profiles.map((p) => (
                <Checkbox
                  key={p.id}
                  label={p.name}
                  checked={chosen.includes(p)}
                  onChange={() => toggleProfile(p.id)}
                />
              ))}
            </CheckboxRow>
          </FieldGroup>

          <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
            <Field
              label="Start time"
              htmlFor="automation-time"
              hint={<p>If the computer is asleep, the run starts when it wakes up.</p>}
            >
              <input
                id="automation-time"
                type="time"
                value={settings.run_time}
                onChange={(e) => set({ run_time: e.target.value })}
                className={textInputClass}
              />
            </Field>
            <Field
              label="Applications per profile"
              htmlFor="automation-max_applications"
              hint={<p>At most, per day. The rest is written the next day.</p>}
            >
              {number("max_applications", 0, MAX_APPLICATIONS)}
            </Field>
            <Field
              label="Keyword packs per profile"
              htmlFor="automation-packs_per_day"
              hint={
                <p>
                  The packs that haven&apos;t run for the longest.{" "}
                  {searchesPerDay(profiles, settings)} searches a day, each one a billed Apify run.
                </p>
              }
            >
              {number("packs_per_day", 1, MAX_PACKS_PER_DAY)}
            </Field>
            <Field
              label="Max posting age (days)"
              htmlFor="automation-max_age_days"
              hint={<p>Only for the daily run, instead of the value above.</p>}
            >
              {number("max_age_days", 1, MAX_AGE_DAYS)}
            </Field>
          </div>

          <Checkbox
            label="Telegram message after each run"
            checked={settings.telegram_enabled}
            onChange={() => set({ telegram_enabled: !settings.telegram_enabled })}
          />

          <div className="space-y-3 text-[12px] leading-relaxed text-text-faint">
            <div>
              <p className="text-[13px] font-medium text-text">Up next</p>
              {chosen.map((p) => (
                <p key={p.id}>
                  {p.name}:{" "}
                  {p.packs
                    .slice(0, settings.packs_per_day)
                    .map((pack) => pack.name)
                    .join(", ") || "no keywords yet"}
                </p>
              ))}
            </div>
            <div>
              <p className="text-[13px] font-medium text-text">Last run</p>
              <LastRun run={lastRun} />
            </div>
          </div>
        </>
      )}
    </SettingsSection>
  );
}
