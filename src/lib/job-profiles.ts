// Job profiles: one search per kind of job. Pure module — used by the browser
// and the server. Reading the active one from the request: job-profiles-server.ts.

export interface JobProfile {
  id: string;
  name: string;
}

/** GET /api/job-profiles */
export interface JobProfilesResponse {
  profiles: JobProfile[];
  activeId: string;
}

/** The profile everything from before job profiles belongs to (migration 042). */
export const FIRST_PROFILE_ID = "00000000-0000-4000-8000-000000000001";

/** Which profile this browser works in. Readable by the page, holds no secret. */
export const PROFILE_COOKIE = "job_profile";

export const MAX_PROFILE_NAME = 40;

/** A profile name as stored: trimmed, single-spaced; null when empty or too long. */
export function cleanProfileName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const name = value.trim().replace(/\s+/g, " ");
  return name && name.length <= MAX_PROFILE_NAME ? name : null;
}

/** The cookie's profile if it still exists, otherwise the first one. */
export function pickActiveProfile(
  profiles: JobProfile[],
  wanted: string | null | undefined,
): JobProfile | null {
  return profiles.find((p) => p.id === wanted) ?? profiles[0] ?? null;
}

/** Up to two letters for the narrow sidebar: "IT" → "IT", "Performance Marketing" → "PM". */
export function profileInitials(name: string): string {
  const words = name.split(/[\s\-/&]+/).filter(Boolean);
  const letters = words.length > 1 ? words[0][0] + words[1][0] : (words[0] ?? "?").slice(0, 2);
  return letters.toUpperCase();
}

/** The profile cookie out of a document.cookie string. */
export function profileFromCookies(cookies: string): string | null {
  for (const part of cookies.split(";")) {
    const [key, value] = part.trim().split("=");
    if (key === PROFILE_COOKIE) return value || null;
  }
  return null;
}

/** The document.cookie assignment that makes a profile the active one, for a year. */
export function profileCookie(id: string): string {
  return `${PROFILE_COOKIE}=${id}; path=/; max-age=31536000; samesite=lax`;
}
