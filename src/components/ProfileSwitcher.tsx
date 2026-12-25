"use client";

import { useEffect, useEffectEvent, useState } from "react";
import { Check, PencilSimple, Plus, Trash } from "@phosphor-icons/react/dist/ssr";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { buttonPrimary, iconButton, inputClass } from "@/components/controls";
import { DEMO_SAVE_MESSAGE, ErrorBanner } from "@/components/form";
import { Modal } from "@/components/Modal";
import {
  MAX_PROFILE_NAME,
  profileCookie,
  profileFromCookies,
  profileInitials,
  type JobProfile,
  type JobProfilesResponse,
} from "@/lib/job-profiles";
import { useUnsavedChanges } from "@/lib/unsaved-changes";

function rememberProfile(id: string) {
  document.cookie = profileCookie(id);
}

async function send(url: string, method: string, body?: unknown) {
  const res = await fetch(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || "That didn't work");
  return data;
}

/**
 * Shows the active job profile in the sidebar and opens the dialog to switch,
 * add, rename or delete profiles. Switching loads the page afresh, so nothing
 * of the previous profile stays on screen.
 */
export function ProfileSwitcher({
  className,
  children,
}: {
  className: string;
  /** The sidebar's tooltip, given the label to show. */
  children: (label: string) => React.ReactNode;
}) {
  const { dirty } = useUnsavedChanges();
  const [data, setData] = useState<JobProfilesResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [newName, setNewName] = useState("");
  const [renaming, setRenaming] = useState<JobProfile | null>(null);
  const [deleting, setDeleting] = useState<JobProfile | null>(null);

  useEffect(() => {
    let ignore = false;
    fetch("/api/job-profiles")
      .then(async (res) => {
        const body = await res.json();
        if (!res.ok) throw new Error(body.error || "Loading the job profiles failed");
        return body as JobProfilesResponse;
      })
      .then((body) => {
        if (ignore) return;
        rememberProfile(body.activeId);
        setData(body);
      })
      .catch((err) => {
        if (!ignore) setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      ignore = true;
    };
  }, []);

  // The cookie is shared by all tabs. Coming back to a tab after switching in
  // another one, this page would save into the wrong profile: load it again,
  // or with unsaved changes go back to the profile they belong to.
  const onFocus = useEffectEvent(() => {
    if (!data || profileFromCookies(document.cookie) === data.activeId) return;
    if (dirty) rememberProfile(data.activeId);
    else window.location.reload();
  });
  useEffect(() => {
    const listener = () => onFocus();
    window.addEventListener("focus", listener);
    return () => window.removeEventListener("focus", listener);
  }, []);

  const active = data?.profiles.find((p) => p.id === data.activeId);
  const label = active ? `Job profile: ${active.name}` : "Job profiles";

  function switchTo(id: string) {
    rememberProfile(id);
    window.location.reload();
  }

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
    setBusy(false);
  }

  function create(e: React.FormEvent) {
    e.preventDefault();
    run(async () => {
      const created = await send("/api/job-profiles", "POST", { name: newName });
      if (created.demo) throw new Error(DEMO_SAVE_MESSAGE);
      rememberProfile(created.id);
      // A new profile has no skills yet, and nothing is scored without them.
      // A full load, so nothing of the previous profile stays in memory.
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination
      window.location.assign("/preferences");
    });
  }

  function rename(e: React.FormEvent) {
    e.preventDefault();
    if (!renaming) return;
    run(async () => {
      const saved = await send(`/api/job-profiles/${renaming.id}`, "PATCH", {
        name: renaming.name,
      });
      if (saved.demo) throw new Error(DEMO_SAVE_MESSAGE);
      setData(
        (d) => d && { ...d, profiles: d.profiles.map((p) => (p.id === saved.id ? saved : p)) },
      );
      setRenaming(null);
    });
  }

  function remove() {
    const profile = deleting;
    setDeleting(null);
    if (!profile) return;
    run(async () => {
      const result = await send(`/api/job-profiles/${profile.id}`, "DELETE");
      if (result.demo) throw new Error(DEMO_SAVE_MESSAGE);
      setData((d) => d && { ...d, profiles: d.profiles.filter((p) => p.id !== profile.id) });
    });
  }

  function close() {
    setOpen(false);
    setRenaming(null);
    if (data) setError(null);
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={label}
        aria-haspopup="dialog"
        className={className}
      >
        <span className="flex size-8 items-center justify-center rounded-[9px] border border-border-strong text-[11px] font-semibold text-text transition-colors group-hover:border-border-hover group-hover:bg-surface-hover">
          {active ? profileInitials(active.name) : "–"}
        </span>
        {children(label)}
      </button>

      {open && (
        <Modal
          title="Job profiles"
          description="Each profile has its own keywords, skills, cover letter profile, jobs and statistics."
          onClose={close}
        >
          {error && <ErrorBanner>{error}</ErrorBanner>}
          {dirty && (
            <p className="mb-3 text-[13px] text-text-muted">
              Save or discard your changes on this page before you switch.
            </p>
          )}
          <ul className="space-y-1.5 overflow-y-auto">
            {data?.profiles.map((profile) =>
              renaming?.id === profile.id ? (
                <li key={profile.id}>
                  <form onSubmit={rename} className="flex gap-1.5">
                    <input
                      autoFocus
                      aria-label="Profile name"
                      value={renaming.name}
                      maxLength={MAX_PROFILE_NAME}
                      onChange={(e) => setRenaming({ ...renaming, name: e.target.value })}
                      className={`${inputClass} min-w-0 flex-1`}
                    />
                    <button
                      type="submit"
                      disabled={busy || !renaming.name.trim()}
                      className={buttonPrimary}
                    >
                      Save
                    </button>
                  </form>
                </li>
              ) : (
                <li key={profile.id} className="flex gap-1.5">
                  <button
                    type="button"
                    disabled={busy || dirty || profile.id === data.activeId}
                    aria-current={profile.id === data.activeId ? "true" : undefined}
                    onClick={() => switchTo(profile.id)}
                    className={`flex h-9 min-w-0 flex-1 items-center justify-between gap-2 rounded-xl border px-3 text-left text-[13px] font-medium text-text outline-none transition-colors focus-visible:ring-2 focus-visible:ring-primary/40 ${
                      profile.id === data.activeId
                        ? "border-primary"
                        : "border-border-strong hover:bg-surface-hover disabled:opacity-50"
                    }`}
                  >
                    <span className="truncate">{profile.name}</span>
                    {profile.id === data.activeId && <Check size={14} weight="bold" />}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    aria-label={`Rename ${profile.name}`}
                    onClick={() => setRenaming(profile)}
                    className={iconButton}
                  >
                    <PencilSimple size={15} />
                  </button>
                  {profile.id !== data.activeId && (
                    <button
                      type="button"
                      disabled={busy}
                      aria-label={`Delete ${profile.name}`}
                      onClick={() => setDeleting(profile)}
                      className={iconButton}
                    >
                      <Trash size={15} />
                    </button>
                  )}
                </li>
              ),
            )}
          </ul>
          {data && (
            <form onSubmit={create} className="mt-4 border-t border-border pt-4">
              <div className="flex gap-1.5">
                <input
                  aria-label="Name of the new profile"
                  placeholder="New profile, e.g. Performance Marketing"
                  value={newName}
                  maxLength={MAX_PROFILE_NAME}
                  onChange={(e) => setNewName(e.target.value)}
                  className={`${inputClass} min-w-0 flex-1`}
                />
                <button
                  type="submit"
                  disabled={busy || dirty || !newName.trim()}
                  className={buttonPrimary}
                >
                  <Plus size={15} weight="bold" />
                  Add
                </button>
              </div>
              <p className="mt-2 text-[12px] text-text-faint">
                Takes over locations, work model, languages, job boards and contact details from the
                current profile. Skills and keywords start empty.
              </p>
            </form>
          )}
        </Modal>
      )}
      <ConfirmDialog
        open={deleting !== null}
        title="Delete job profile"
        message={`Delete “${deleting?.name}” with its settings, jobs and statistics? This can't be undone.`}
        confirmLabel="Delete"
        cancelLabel="Cancel"
        onConfirm={remove}
        onCancel={() => setDeleting(null)}
      />
    </>
  );
}
