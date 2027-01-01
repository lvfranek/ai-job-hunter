import { describe, expect, it } from "vitest";
import { pickChat, type Update } from "./telegram";

const from = (id: number, text: string, type = "private"): Update => ({
  message: { text, chat: { id, type } },
});

describe("pickChat", () => {
  it("takes the chat that started with the code, even among several", () => {
    expect(pickChat([from(1, "hi"), from(2, "/start abc")], "abc")).toBe("2");
  });
  it("takes the only private chat without a code", () => {
    expect(pickChat([from(1, "hi"), from(1, "again"), from(9, "x", "group")], "abc")).toBe("1");
  });
  it("never guesses between several chats", () => {
    expect(pickChat([from(1, "hi"), from(2, "/start other")], "abc")).toBeNull();
    expect(pickChat([from(1, "/start "), from(2, "/start")], "")).toBeNull();
  });
  it("finds nothing without messages", () => {
    expect(pickChat([{}], "abc")).toBeNull();
  });
});
