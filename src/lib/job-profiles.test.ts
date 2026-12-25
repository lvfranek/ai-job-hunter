import { describe, expect, it } from "vitest";
import {
  cleanProfileName,
  pickActiveProfile,
  profileFromCookies,
  profileInitials,
} from "@/lib/job-profiles";

const it_ = { id: "a", name: "IT" };
const marketing = { id: "b", name: "Performance Marketing" };

describe("job profiles", () => {
  it("cleans names and rejects empty or overlong ones", () => {
    expect(cleanProfileName("  Performance   Marketing ")).toBe("Performance Marketing");
    expect(cleanProfileName("   ")).toBeNull();
    expect(cleanProfileName("x".repeat(41))).toBeNull();
    expect(cleanProfileName(5)).toBeNull();
  });

  it("falls back to the first profile when the wanted one is gone", () => {
    expect(pickActiveProfile([it_, marketing], "b")).toBe(marketing);
    expect(pickActiveProfile([it_, marketing], "deleted")).toBe(it_);
    expect(pickActiveProfile([it_, marketing], undefined)).toBe(it_);
    expect(pickActiveProfile([], "b")).toBeNull();
  });

  it("shortens names to two letters", () => {
    expect(profileInitials("IT")).toBe("IT");
    expect(profileInitials("Performance Marketing")).toBe("PM");
    expect(profileInitials("sales")).toBe("SA");
  });

  it("reads the cookie", () => {
    expect(profileFromCookies("a=1; job_profile=b; c=2")).toBe("b");
    expect(profileFromCookies("not_job_profile=b")).toBeNull();
  });
});
