"use client";

import { useCallback, useEffect, useState } from "react";
import { buttonPrimary, buttonSecondary } from "@/components/controls";
import { ErrorBanner, Field, textInputClass } from "@/components/form";
import type { TelegramStatus } from "@/lib/telegram";

const POLL_MS = 3000;

/** Connects the Telegram bot: paste the token, press Start, done. Works right away, without Save. */
export function TelegramConnect() {
  const [status, setStatus] = useState<TelegramStatus | null>(null);
  const [token, setToken] = useState("");
  const [code] = useState(() => crypto.randomUUID().replaceAll("-", ""));
  const [waiting, setWaiting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [changing, setChanging] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/telegram")
      .then(async (res) => {
        const data = await res.json();
        if (!res.ok) throw new Error(data.error);
        setStatus(data);
      })
      .catch((e) => {
        setError(e instanceof Error ? e.message : String(e));
        setStatus({ bot: null, connected: false });
      });
  }, []);

  const connect = useCallback(
    async (newToken?: string) => {
      const res = await fetch("/api/telegram", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code, token: newToken }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data) throw new Error(data?.error ?? "Connecting failed");
      setStatus({ bot: data.bot, connected: data.connected });
      if (data.demo) setMessage("Demo mode: nothing was sent");
      else if (data.connected) setMessage("Message sent, check Telegram");
      if (data.connected) setWaiting(false);
    },
    [code],
  );

  async function run(newToken?: string) {
    setError(null);
    setMessage(null);
    setBusy(true);
    try {
      await connect(newToken);
      setToken("");
      setChanging(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  // After the click on "Open Telegram": look every few seconds whether Start was pressed.
  useEffect(() => {
    if (!waiting) return;
    let timer: ReturnType<typeof setTimeout>;
    let stopped = false;
    const poll = async () => {
      try {
        await connect();
      } catch {
        // tries again
      }
      if (!stopped) timer = setTimeout(poll, POLL_MS);
    };
    timer = setTimeout(poll, POLL_MS);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [waiting, connect]);

  if (!status) return <p className="text-[13px] text-text-faint">Loading…</p>;

  return (
    <div className="space-y-3">
      {error && <ErrorBanner>{error}</ErrorBanner>}

      {!status.bot || changing ? (
        <Field
          label="Telegram bot token"
          htmlFor="telegram-token"
          hint={
            <p>
              In Telegram, write <code>/newbot</code> to @BotFather and paste the token it gives
              you.
            </p>
          }
        >
          <div className="flex gap-2">
            <input
              id="telegram-token"
              type="password"
              autoComplete="off"
              value={token}
              onChange={(e) => setToken(e.target.value)}
              className={textInputClass}
            />
            <button
              type="button"
              onClick={() => run(token)}
              disabled={busy || !token.trim()}
              className={buttonPrimary}
            >
              {busy ? "Connecting…" : "Connect"}
            </button>
          </div>
        </Field>
      ) : (
        <>
          <p role="status" className="flex items-center gap-1.5 text-[13px] text-text-muted">
            <span
              className={`size-2 rounded-full ${status.connected ? "bg-emerald-500" : "bg-amber-400"}`}
              aria-hidden="true"
            />
            {status.connected
              ? `Telegram connected (@${status.bot})`
              : waiting
                ? "Waiting for you to press Start in Telegram…"
                : "One step left: open your bot and press Start."}
          </p>
          <div className="flex flex-wrap items-center gap-3">
            {status.connected ? (
              <button
                type="button"
                onClick={() => run()}
                disabled={busy}
                className={buttonSecondary}
              >
                {busy ? "Sending…" : "Send test message"}
              </button>
            ) : (
              <a
                href={`https://t.me/${status.bot}?start=${code}`}
                target="_blank"
                rel="noreferrer"
                onClick={() => setWaiting(true)}
                className={buttonPrimary}
              >
                Open Telegram
              </a>
            )}
            <button
              type="button"
              onClick={() => {
                setWaiting(false);
                setMessage(null);
                setChanging(true);
              }}
              className="text-[12px] text-text-faint underline underline-offset-2 hover:text-text-muted"
            >
              Use another bot
            </button>
            {message && <span className="text-[13px] text-emerald-700">{message}</span>}
          </div>
        </>
      )}
    </div>
  );
}
