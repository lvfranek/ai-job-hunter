import { getCredential, setCredential } from "@/lib/credentials";

export interface TelegramStatus {
  /** The bot's username, null without a working token. */
  bot: string | null;
  connected: boolean;
}

export interface Update {
  message?: { text?: string; chat?: { id: number; type: string } };
}

class TelegramError extends Error {
  constructor(readonly status: number) {
    super(`Telegram responded ${status}`);
  }
}

async function call(token: string, method: string, body: object = {}): Promise<unknown> {
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  // The URL holds the token, so errors only name the status.
  if (!res.ok) throw new TelegramError(res.status);
  return ((await res.json()) as { result: unknown }).result;
}

/**
 * The chat to write to: the one that pressed Start through our link (it carries
 * the code). Otherwise the only private chat there is — never a guess between several.
 */
export function pickChat(updates: Update[], code: string): string | null {
  const messages = updates.flatMap(({ message }) =>
    message?.chat?.type === "private"
      ? [{ id: String(message.chat.id), text: message.text?.trim() }]
      : [],
  );
  const started = code && messages.find(({ text }) => text === `/start ${code}`);
  if (started) return started.id;
  const ids = new Set(messages.map(({ id }) => id));
  return ids.size === 1 ? [...ids][0] : null;
}

async function botName(token: string): Promise<string | null> {
  if (!/^\d+:[\w-]+$/.test(token)) return null;
  try {
    return ((await call(token, "getMe")) as { username: string }).username;
  } catch (error) {
    if (error instanceof TelegramError && [401, 404].includes(error.status)) return null;
    throw error;
  }
}

export async function telegramStatus(): Promise<TelegramStatus> {
  const [token, chatId] = await Promise.all([
    getCredential("telegram_bot_token"),
    getCredential("telegram_chat_id"),
  ]);
  const bot = await botName(token);
  return { bot, connected: Boolean(bot && chatId) };
}

/** Stores a new bot. False if Telegram doesn't know the token. */
export async function saveTelegramBot(token: string): Promise<boolean> {
  if (!(await botName(token))) return false;
  await setCredential("telegram_chat_id", ""); // belongs to the previous bot
  await setCredential("telegram_bot_token", token);
  return true;
}

/** Finds the chat if needed and proves the connection with a message. */
export async function connectTelegram(code: string): Promise<TelegramStatus> {
  const token = await getCredential("telegram_bot_token");
  const bot = await botName(token);
  if (!bot) return { bot: null, connected: false };

  const stored = await getCredential("telegram_chat_id");
  const chatId = stored || pickChat((await call(token, "getUpdates")) as Update[], code);
  if (!chatId) return { bot, connected: false };

  try {
    await call(token, "sendMessage", {
      chat_id: chatId,
      text: "✅ Verbunden. Neue gute Jobs kommen ab jetzt hier an.",
    });
  } catch (error) {
    // Wrong or blocked chat: forget it, so connecting can start over.
    if (error instanceof TelegramError && [400, 403].includes(error.status)) {
      if (stored) await setCredential("telegram_chat_id", "");
      return { bot, connected: false };
    }
    throw error;
  }
  if (!stored) await setCredential("telegram_chat_id", chatId);
  return { bot, connected: true };
}

/** Never throws: a message that can't be sent must not fail the run. */
export async function sendTelegram(text: string): Promise<boolean> {
  try {
    const token = await getCredential("telegram_bot_token");
    const chatId = await getCredential("telegram_chat_id");
    if (!token || !chatId) return false;
    await call(token, "sendMessage", { chat_id: chatId, text });
    return true;
  } catch (error) {
    console.error("Telegram message failed:", error instanceof Error ? error.message : "unknown");
    return false;
  }
}
