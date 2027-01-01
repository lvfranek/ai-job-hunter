import { getCredential, setCredential } from "@/lib/credentials";

async function call(token: string, method: string, body: object): Promise<unknown> {
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  // The URL holds the token, so errors only name the status.
  if (!res.ok) throw new Error(`Telegram responded ${res.status}`);
  return ((await res.json()) as { result: unknown }).result;
}

interface Update {
  message?: { chat?: { id: number; type: string } };
}

/**
 * The chat to write to. Without one stored it's read from the bot's messages —
 * only if exactly one person wrote to it, so nobody else can end up as the recipient.
 */
export async function telegramChat(): Promise<{ token: string; chatId: string } | null> {
  const token = await getCredential("telegram_bot_token");
  if (!token) return null;
  const stored = await getCredential("telegram_chat_id");
  if (stored) return { token, chatId: stored };

  const updates = (await call(token, "getUpdates", {})) as Update[];
  const chats = new Set(
    updates.flatMap(({ message }) =>
      message?.chat?.type === "private" ? [String(message.chat.id)] : [],
    ),
  );
  if (chats.size !== 1) return null;
  const [chatId] = chats;
  await setCredential("telegram_chat_id", chatId);
  return { token, chatId };
}

/** Never throws: a message that can't be sent must not fail the run. */
export async function sendTelegram(text: string): Promise<boolean> {
  try {
    const chat = await telegramChat();
    if (!chat) return false;
    await call(chat.token, "sendMessage", { chat_id: chat.chatId, text });
    return true;
  } catch (error) {
    console.error("Telegram message failed:", error instanceof Error ? error.message : "unknown");
    return false;
  }
}
