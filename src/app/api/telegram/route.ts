import { NextRequest, NextResponse } from "next/server";
import { connectTelegram, saveTelegramBot, telegramStatus } from "@/lib/telegram";

function failed(error: unknown) {
  console.error("Telegram:", error instanceof Error ? error.message : "unknown");
  return NextResponse.json({ error: "Telegram can't be reached right now" }, { status: 502 });
}

export async function GET() {
  try {
    return NextResponse.json(await telegramStatus());
  } catch (error) {
    return failed(error);
  }
}

/** { token } stores a new bot, { code } is the one in the Start link. Sends a message once connected. */
export async function POST(request: NextRequest) {
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const token = typeof body?.token === "string" ? body.token.trim() : "";
  const code = typeof body?.code === "string" ? body.code : "";
  try {
    if (token && !(await saveTelegramBot(token))) {
      return NextResponse.json(
        { error: "Telegram doesn't know this token. Copy it again from @BotFather." },
        { status: 400 },
      );
    }
    return NextResponse.json(await connectTelegram(code));
  } catch (error) {
    return failed(error);
  }
}
