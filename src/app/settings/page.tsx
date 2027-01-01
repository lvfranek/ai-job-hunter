"use client";

import { useEffect, useState } from "react";
import { Checkbox } from "@/components/Checkbox";
import {
  CheckboxRow,
  DEMO_SAVE_MESSAGE,
  ErrorBanner,
  Field,
  FieldGroup,
  PageHeader,
  SaveBar,
  SettingsSection,
  textInputClass,
} from "@/components/form";
import { Select } from "@/components/controls";
import { chanceLabels } from "@/lib/chance";
import { useDirtyGuard } from "@/lib/unsaved-changes";
import { KEYWORD_SLOTS, normalizeKeyword, type KeywordStat } from "@/lib/keyword-stats";
import { dedupeKeywords, MAX_LIBRARY, type KeywordLibraryData } from "@/lib/keyword-library";
import type { NotificationChance } from "@/lib/types";
import { sanitizeAutomation, type AutomationData } from "@/lib/automation";
import { ApiKeysSection } from "./ApiKeysSection";
import { AutomationSection } from "./AutomationSection";
import { KeywordLibrary, StrengthPill } from "./KeywordLibrary";

// Each portal is scraped once per keyword (most job boards return nothing for
// "kw1 OR kw2"), so keywords are a small fixed set, not a free list.

function padKeywords(list: string[]): string[] {
  return Array.from({ length: KEYWORD_SLOTS }, (_, i) => list[i] ?? "");
}

interface PortalToggles {
  indeed: boolean;
  linkedin: boolean;
  xing: boolean;
  stepstone: boolean;
  arbeitsagentur: boolean;
}

interface SettingsForm {
  scraper_search_keywords: string[];
  scraper_location: string;
  scraper_max_posting_age_days: number;
  scraper_results_per_scan: number;
  remote_only: boolean;
  portal_toggles: PortalToggles;
  notification_min_chance: NotificationChance;
}

const PORTALS: { key: keyof PortalToggles; label: string }[] = [
  { key: "indeed", label: "Indeed" },
  { key: "linkedin", label: "LinkedIn" },
  { key: "xing", label: "Xing" },
  { key: "stepstone", label: "Stepstone" },
  { key: "arbeitsagentur", label: "Arbeitsagentur" },
];

const DEFAULTS: SettingsForm = {
  scraper_search_keywords: [],
  scraper_location: "",
  scraper_max_posting_age_days: 30,
  scraper_results_per_scan: 25,
  remote_only: false,
  portal_toggles: {
    indeed: true,
    linkedin: true,
    xing: true,
    stepstone: true,
    arbeitsagentur: true,
  },
  notification_min_chance: "good",
};

function toForm(data: Record<string, unknown>): SettingsForm {
  return {
    scraper_search_keywords: padKeywords(
      ((data.scraper_search_keywords as string[]) ?? DEFAULTS.scraper_search_keywords).slice(
        0,
        KEYWORD_SLOTS,
      ),
    ),
    scraper_location: (data.scraper_location as string) ?? DEFAULTS.scraper_location,
    scraper_max_posting_age_days:
      (data.scraper_max_posting_age_days as number) ?? DEFAULTS.scraper_max_posting_age_days,
    scraper_results_per_scan:
      (data.scraper_results_per_scan as number) ?? DEFAULTS.scraper_results_per_scan,
    remote_only: (data.remote_only as boolean) ?? DEFAULTS.remote_only,
    portal_toggles: {
      ...DEFAULTS.portal_toggles,
      ...(data.portal_toggles as Partial<PortalToggles>),
    },
    notification_min_chance:
      data.notification_min_chance === "very_good" ? "very_good" : DEFAULTS.notification_min_chance,
  };
}

export default function SettingsPage() {
  const [form, setForm] = useState<SettingsForm>(DEFAULTS);
  const [savedSnapshot, setSavedSnapshot] = useState(JSON.stringify(DEFAULTS));
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [apiKeysDirty, setApiKeysDirty] = useState(false);
  const [webhookConfigured, setWebhookConfigured] = useState(false);
  // Keyword library + packs live in their own endpoint (migration 041) but save
  // with the same Save button.
  const [keywordData, setKeywordData] = useState<KeywordLibraryData>({
    ready: false,
    library: [],
    packs: [],
  });
  const [keywordSnapshot, setKeywordSnapshot] = useState("");
  const [keywordStats, setKeywordStats] = useState<KeywordStat[]>([]);
  // The daily automation (migration 043): shared by all profiles, same Save button.
  const [automation, setAutomation] = useState<AutomationData | null>(null);
  const [automationSnapshot, setAutomationSnapshot] = useState("");
  const automationDirty = Boolean(
    automation?.ready && JSON.stringify(automation.settings) !== automationSnapshot,
  );
  const keywordsDirty = keywordData.ready && JSON.stringify(keywordData) !== keywordSnapshot;

  useDirtyGuard(
    (!loading && (JSON.stringify(form) !== savedSnapshot || keywordsDirty || automationDirty)) ||
      apiKeysDirty,
  );

  useEffect(() => {
    fetch("/api/settings")
      .then((res) => res.json())
      .then((data) => {
        const next = toForm(data);
        setForm(next);
        setSavedSnapshot(JSON.stringify(next));
        setWebhookConfigured(Boolean(data.webhook_configured));
      })
      .finally(() => setLoading(false));
    fetch("/api/keywords")
      .then((res) => (res.ok ? res.json() : null))
      .then((data: KeywordLibraryData | null) => {
        if (!data) return;
        setKeywordData(data);
        setKeywordSnapshot(JSON.stringify(data));
      })
      .catch((e) => console.error("Loading keyword library failed:", e));
    fetch("/api/automation")
      .then((res) => (res.ok ? res.json() : null))
      .then((data: AutomationData | null) => {
        if (!data) return;
        setAutomation(data);
        setAutomationSnapshot(JSON.stringify(data.settings));
      })
      .catch((e) => console.error("Loading automation failed:", e));
    // Strength per keyword — the same numbers as the Statistics page.
    fetch("/api/stats")
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => setKeywordStats(Array.isArray(data?.keywords) ? data.keywords : []))
      .catch((e) => console.error("Loading keyword stats failed:", e));
  }, []);

  useEffect(() => {
    if (!message) return;
    const t = setTimeout(() => setMessage(null), 3000);
    return () => clearTimeout(t);
  }, [message]);

  async function handleSave() {
    setError(null);

    const cleanedKeywords = form.scraper_search_keywords
      .map((k) => k.trim())
      .filter(Boolean)
      .slice(0, KEYWORD_SLOTS);
    if (cleanedKeywords.length === 0) return setError("Add at least one search keyword");
    if (!form.scraper_location.trim()) return setError("Add a scraper location");
    if (form.scraper_max_posting_age_days <= 0)
      return setError("Max posting age must be greater than 0");
    if (form.scraper_results_per_scan <= 0)
      return setError("Results per scan must be greater than 0");
    if (!Object.values(form.portal_toggles).some(Boolean))
      return setError("Select at least one job board to search");

    const normalizedForm = { ...form, scraper_search_keywords: padKeywords(cleanedKeywords) };

    setSaving(true);
    try {
      const res = await fetch("/api/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...form, scraper_search_keywords: cleanedKeywords }),
      });
      if (!res.ok) throw new Error("Failed to save settings");
      const data = await res.json().catch(() => null);
      if (keywordData.ready) {
        // Every keyword that was ever in the search stays in the library.
        const nextKeywords: KeywordLibraryData = {
          ...keywordData,
          library: dedupeKeywords([...keywordData.library, ...cleanedKeywords], MAX_LIBRARY),
        };
        const kwRes = await fetch("/api/keywords", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(nextKeywords),
        });
        if (!kwRes.ok) throw new Error("Failed to save keyword packs");
        setKeywordData(nextKeywords);
        setKeywordSnapshot(JSON.stringify(nextKeywords));
      }
      if (automation?.ready && automationDirty) {
        const settings = sanitizeAutomation(automation.settings);
        const autoRes = await fetch("/api/automation", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(settings),
        });
        if (!autoRes.ok) throw new Error("Failed to save automation");
        setAutomation({ ...automation, settings });
        setAutomationSnapshot(JSON.stringify(settings));
      }
      setForm(normalizedForm);
      setSavedSnapshot(JSON.stringify(normalizedForm));
      setMessage(data?.demo ? DEMO_SAVE_MESSAGE : "Settings saved");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }

  const activeKeywordCount = form.scraper_search_keywords.filter((k) => k.trim()).length;
  const activeBoardCount = Object.values(form.portal_toggles).filter(Boolean).length;
  const estimatedRuns = activeKeywordCount * activeBoardCount;
  const estimatedMaxJobs = estimatedRuns * (form.scraper_results_per_scan || 0);

  const dirty =
    !loading && (JSON.stringify(form) !== savedSnapshot || keywordsDirty || automationDirty);
  const statOf = (keyword: string) =>
    keywordStats.find((s) => normalizeKeyword(s.keyword) === normalizeKeyword(keyword)) ?? null;

  return (
    <main id="main" tabIndex={-1} className="px-4 pt-3 pb-8 sm:px-6 sm:pt-6 sm:pb-6">
      <PageHeader
        title="Scraping Settings"
        description="Adjust keywords, job boards, notifications and connections."
      />

      {error && <ErrorBanner>{error}</ErrorBanner>}

      {loading ? (
        <p className="text-[13px] text-text-faint">Loading…</p>
      ) : (
        <div className="space-y-4">
          <SettingsSection
            title="Search"
            description={
              <>
                <p>What to look for on Indeed, LinkedIn and the other boards.</p>
                <p>
                  Indeed, LinkedIn, and Xing results can differ a little between scans a few minutes
                  apart — those sites rank their own search results and that ranking isn&apos;t
                  perfectly stable. Nothing you&apos;ve already seen gets added twice; duplicates
                  are always skipped.
                </p>
              </>
            }
          >
            <FieldGroup
              legend="Search keywords"
              hint={
                <p>
                  One keyword per field (each may be several words). Every board is scraped once per
                  keyword — most job boards return nothing for &quot;A OR B&quot;. Leave fields
                  blank to use fewer.
                </p>
              }
            >
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {form.scraper_search_keywords.map((keyword, i) => (
                  <div key={i} className="relative">
                    <input
                      value={keyword}
                      onChange={(e) => {
                        const next = form.scraper_search_keywords.map((k, j) =>
                          j === i ? e.target.value : k,
                        );
                        setForm({ ...form, scraper_search_keywords: next });
                      }}
                      placeholder={
                        ["Software Entwickler", "Frontend Developer", "React Engineer", "", ""][
                          i
                        ] || `Keyword ${i + 1}`
                      }
                      aria-label={`Keyword ${i + 1}`}
                      className={`${textInputClass} ${keyword.trim() ? "pr-24" : ""}`}
                    />
                    {keyword.trim() && (
                      <span className="pointer-events-auto absolute top-1/2 right-2 -translate-y-1/2">
                        <StrengthPill stat={statOf(keyword)} compact />
                      </span>
                    )}
                  </div>
                ))}
              </div>
            </FieldGroup>

            <KeywordLibrary
              ready={keywordData.ready}
              active={form.scraper_search_keywords}
              onActiveChange={(next) => setForm({ ...form, scraper_search_keywords: next })}
              library={keywordData.library}
              onLibraryChange={(library) => setKeywordData({ ...keywordData, library })}
              packs={keywordData.packs}
              onPacksChange={(packs) => setKeywordData({ ...keywordData, packs })}
              stats={keywordStats}
            />

            <Field
              label="Location"
              htmlFor="settings-location"
              hint={
                <p>
                  Where to search for jobs — still applies with Remote only on, e.g. &quot;remote
                  jobs based in Germany&quot; rather than remote jobs worldwide
                </p>
              }
            >
              <input
                id="settings-location"
                value={form.scraper_location}
                onChange={(e) => setForm({ ...form, scraper_location: e.target.value })}
                placeholder="Hamburg, Germany"
                className={textInputClass}
              />
            </Field>

            <div>
              <Checkbox
                label="Remote only"
                checked={form.remote_only}
                onChange={() => setForm({ ...form, remote_only: !form.remote_only })}
              />
              <p className="mt-1.5 text-[12px] leading-relaxed text-text-faint">
                Narrows to remote positions, on top of the location above — doesn&apos;t search
                worldwide. Works on Indeed, LinkedIn, Stepstone, and Arbeitsagentur; on Xing
                it&apos;s approximated by adding &quot;remote&quot; to the search keywords, since
                that board has no dedicated remote filter.
              </p>
            </div>
          </SettingsSection>

          <SettingsSection
            title="Volume & freshness"
            description={<p>How many jobs each scan fetches, and how old they may be.</p>}
          >
            <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
              <Field
                label="Max posting age (days)"
                htmlFor="settings-max-age"
                hint={
                  <>
                    <p>
                      Only show jobs posted within this many days — each job board only offers a few
                      fixed windows (e.g. 24h/week/month), so this snaps to the closest one that
                      doesn&apos;t cut out jobs you asked for
                    </p>
                    <p>
                      This is your main lever for freshness on Indeed, LinkedIn, and Xing — none of
                      the three let us request &quot;newest first&quot; results, so a tighter window
                      is what actually keeps old postings out. Stepstone and Arbeitsagentur are
                      always sorted newest-first automatically.
                    </p>
                  </>
                }
              >
                <input
                  id="settings-max-age"
                  type="number"
                  min={1}
                  value={form.scraper_max_posting_age_days}
                  onChange={(e) =>
                    setForm({ ...form, scraper_max_posting_age_days: Number(e.target.value) })
                  }
                  className={textInputClass}
                />
              </Field>

              <Field
                label="Results per search"
                htmlFor="settings-results-per-scan"
                hint={
                  <>
                    <p>
                      Max jobs fetched per keyword, per board, per scan. A scan runs one search for
                      every keyword × board combination.
                    </p>
                    <p className="text-text-muted">
                      {activeKeywordCount} keyword{activeKeywordCount === 1 ? "" : "s"} ×{" "}
                      {activeBoardCount} board{activeBoardCount === 1 ? "" : "s"} ×{" "}
                      {form.scraper_results_per_scan || 0} ={" "}
                      <span className="font-medium">
                        up to {estimatedMaxJobs.toLocaleString()} jobs per scan
                      </span>{" "}
                      ({estimatedRuns} search{estimatedRuns === 1 ? "" : "es"})
                    </p>
                    {estimatedMaxJobs > 750 && (
                      <p className="rounded-xl border border-amber-300 bg-amber-100 px-3.5 py-2 text-amber-800">
                        That&apos;s a large scan — every search is a billed Apify run. Consider
                        fewer keywords or boards, or a lower number here.
                      </p>
                    )}
                  </>
                }
              >
                <input
                  id="settings-results-per-scan"
                  type="number"
                  min={1}
                  value={form.scraper_results_per_scan}
                  onChange={(e) =>
                    setForm({ ...form, scraper_results_per_scan: Number(e.target.value) })
                  }
                  className={textInputClass}
                />
              </Field>
            </div>
          </SettingsSection>

          <SettingsSection
            title="Job boards"
            description={<p>Every selected board is searched once per keyword.</p>}
          >
            <FieldGroup legend="Which job boards should we search?">
              <CheckboxRow>
                {PORTALS.map(({ key, label }) => (
                  <Checkbox
                    key={key}
                    label={label}
                    checked={form.portal_toggles[key]}
                    onChange={() =>
                      setForm({
                        ...form,
                        portal_toggles: {
                          ...form.portal_toggles,
                          [key]: !form.portal_toggles[key],
                        },
                      })
                    }
                  />
                ))}
              </CheckboxRow>
            </FieldGroup>
          </SettingsSection>

          {automation && (
            <AutomationSection
              data={automation}
              onChange={(settings) => setAutomation({ ...automation, settings })}
            />
          )}

          <SettingsSection
            title="Notifications"
            description={<p>For automated runs via the cron endpoint — see README for setup.</p>}
          >
            <Field
              label="Notify me about"
              htmlFor="settings-notification-chance"
              hint={
                <>
                  <p>
                    Newly scored jobs with this chance or better trigger a webhook notification.
                    Only affects the webhook — the dashboard still shows every job. Configure the
                    webhook URL via the <code>NOTIFICATION_WEBHOOK_URL</code> environment variable.
                  </p>
                  <p className="flex items-center gap-1.5 pt-1 text-text-muted">
                    <span
                      className={`size-2 rounded-full ${
                        webhookConfigured ? "bg-emerald-500" : "bg-slate-300"
                      }`}
                      aria-hidden="true"
                    />
                    {webhookConfigured ? "Webhook configured" : "No webhook configured"}
                  </p>
                </>
              }
            >
              <Select
                id="settings-notification-chance"
                value={form.notification_min_chance}
                onChange={(e) =>
                  setForm({
                    ...form,
                    notification_min_chance: e.target.value as NotificationChance,
                  })
                }
                className="max-w-60"
              >
                <option value="good">{chanceLabels.good} or better</option>
                <option value="very_good">{chanceLabels.very_good} only</option>
              </Select>
            </Field>
          </SettingsSection>

          <ApiKeysSection onDirtyChange={setApiKeysDirty} />
        </div>
      )}

      {!loading && (
        <SaveBar
          dirty={dirty}
          saving={saving}
          onSave={handleSave}
          label="Save settings"
          error={error}
          savedMessage={message}
        />
      )}
    </main>
  );
}
