import test from "node:test";
import assert from "node:assert/strict";
import { sendTelegramVideo } from "../telegram.js";

test("sendTelegramVideo posts a file URL to Local Bot API", async () => {
  const calls: { url: string; body: FormData }[] = [];
  const previous = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    calls.push({ url, body: init?.body as FormData });
    return new Response(
      JSON.stringify({ ok: true, result: { message_id: 9, chat: { id: -100 } } }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }) as typeof fetch;
  try {
    const result = await sendTelegramVideo({
      apiRoot: "http://127.0.0.1:8081",
      token: "123:abc",
      chatId: "-100",
      filePath: "C:\\\\work\\\\clip.mp4",
    });
    assert.equal(result.messageId, "9");
    assert.equal(result.chatId, "-100");
    assert.equal(calls[0].url, "http://127.0.0.1:8081/bot123:abc/sendVideo");
    assert.equal(String(calls[0].body.get("video")).startsWith("file:"), true);
  } finally {
    globalThis.fetch = previous;
  }
});
