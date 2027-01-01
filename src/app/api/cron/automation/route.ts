import { NextRequest, NextResponse } from "next/server";
import { isValidCronToken } from "@/lib/auth";
import { runNextStep } from "@/lib/automation-run";

// One step per call: a scrape of five keywords alone can take several minutes.
export const maxDuration = 300;

// Called by the database clock (migration 044), same bearer token as /api/cron/scrape.
export async function POST(request: NextRequest) {
  if (!isValidCronToken(request.headers.get("authorization"))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    return NextResponse.json(await runNextStep());
  } catch (error) {
    console.error("Automation failed:", error);
    return NextResponse.json({ error: "Automation failed" }, { status: 500 });
  }
}
