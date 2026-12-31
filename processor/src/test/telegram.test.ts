import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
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

test("sendTelegramVideo uploads a file body to Telegram Cloud API", async () => {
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
      apiRoot: "https://api.telegram.org",
      token: "123:abc",
      chatId: "@lright_test",
      filePath: fileURLToPath(import.meta.url),
      fileName: "4.mp4",
    });
    assert.equal(result.messageId, "9");
    const video = calls[0].body.get("video");
    assert.equal(calls[0].url, "https://api.telegram.org/bot123:abc/sendVideo");
    assert.equal(video instanceof File, true);
    assert.equal((video as File).name, "4.mp4");
  } finally {
    globalThis.fetch = previous;
  }
});
