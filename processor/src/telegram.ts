import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { pathToFileURL } from "node:url";

export type TelegramSendInput = {
  apiRoot: string;
  token: string;
  chatId: string;
  filePath: string;
  fileName?: string;
  caption?: string;
  silent?: boolean;
  messageThreadId?: number;
};

export type TelegramSendResult = {
  messageId: string;
  chatId: string;
  url: string;
};

function botRoot(apiRoot: string, token: string) {
  return apiRoot.replace(/\/+$/, "") + "/bot" + token;
}

function isLocalBotApi(apiRoot: string) {
  try {
    const host = new URL(apiRoot).hostname;
    return host === "127.0.0.1" || host === "localhost" || host === "::1";
  } catch {
    return false;
  }
}

export async function sendTelegramVideo(input: TelegramSendInput): Promise<TelegramSendResult> {
  const form = new FormData();
  form.set("chat_id", input.chatId);
  if (input.caption) form.set("caption", input.caption);
  if (input.silent) form.set("disable_notification", "true");
  if (input.messageThreadId) form.set("message_thread_id", String(input.messageThreadId));
  if (isLocalBotApi(input.apiRoot)) {
    // Local Bot API accepts a path the container can read; the file stays on disk.
    form.set("video", pathToFileURL(input.filePath).href);
  } else {
    const buf = await readFile(input.filePath);
    const name = input.fileName || basename(input.filePath);
    form.set("video", new File([buf], name, { type: "video/mp4" }));
  }
  const res = await fetch(botRoot(input.apiRoot, input.token) + "/sendVideo", {
    method: "POST",
    body: form,
  });
  let body: any = {};
  try {
    body = await res.json();
  } catch {
    throw new Error("TELEGRAM_BAD_RESPONSE");
  }
  if (!res.ok || !body.ok) {
    if (res.status >= 500) throw new Error("TELEGRAM_UNAVAILABLE");
    throw new Error("TELEGRAM_REJECTED");
  }
  const messageId = body.result?.message_id;
  const chatId = body.result?.chat?.id;
  if (messageId == null) throw new Error("TELEGRAM_BAD_RESPONSE");
  const chat = chatId == null ? input.chatId : String(chatId);
  return { messageId: String(messageId), chatId: chat, url: "" };
}
