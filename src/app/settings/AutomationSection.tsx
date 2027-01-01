"use client";

import { TelegramConnect } from "./TelegramConnect";
import { Checkbox } from "@/components/Checkbox";
import { Switch } from "@/components/controls";
import { CheckboxRow, Field, FieldGroup, SettingsSection, textInputClass } from "@/components/form";
import {
  activeProfiles,
  MAX_AGE_DAYS,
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
  return (
    <>
      <p className="flex items-center gap-1.5 text-text-muted">
        <span className={`size-2 rounded-full ${runDots[run.status]}`} aria-hidden="true" />
        {run.run_date}: {runLabels[run.status]}
      </p>
      <p>
        {run.jobs_stored} new jobs, {run.jobs_scored} scored, {run.good_jobs} good or better
      </p>
      {run.errors.map((error) => (
        <p key={error} className="break-words text-rose-800">
          {error}
        </p>
      ))}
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

  const number = (key: "packs_per_day" | "max_age_days", min: number, max: number) => (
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
            Scrapes and scores new jobs once a day. Runs in the cloud, your computer can be off.
          </p>
          <p>One setup for all job profiles.</p>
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
              hint={<p>German time. Takes up to an hour.</p>}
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
            label="Telegram message with the new good jobs"
            checked={settings.telegram_enabled}
            onChange={() => set({ telegram_enabled: !settings.telegram_enabled })}
          />
          {settings.telegram_enabled && <TelegramConnect />}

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
