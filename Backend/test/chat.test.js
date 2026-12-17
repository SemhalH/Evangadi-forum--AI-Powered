import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, beforeEach, describe, test } from "node:test";
import { createChatMemoryDb } from "../test-support/chat-memory-db.js";

process.env.JWT_SECRET ||= "chat-test-secret";

const { db } = await import("../db/config.js");
const {
  deleteChatSessionService,
  generateChatReplyService,
  getChatSessionMessagesService,
  listChatSessionsService,
  updateChatSessionService,
} = await import("../src/api/chat/chat.service.js");
const { ServiceUnavailableError } = await import("../src/utils/errors/index.js");

// Every query goes to this in-memory database. The real pool is never used.
const mem = createChatMemoryDb({ users: [7, 8] });
mem.install(db);

const ada = { id: 7, firstName: "Ada", lastName: "Lovelace" };
const bob = { id: 8, firstName: "Bob", lastName: "Builder" };

const okReply = (reply = "Hooks let components keep state.") => async () => ({
  reply,
  model: "mock-model",
});
const send = (user, message, sessionId = null, generateReply = okReply()) =>
  generateChatReplyService({ user, sessionId, message }, { generateReply });

beforeEach(() => mem.reset());
after(async () => {
  await db.end();
});

describe("migration 006_chatbot.sql", () => {
  // Backticks and line endings are removed so the checks read the SQL itself.
  const sql = readFileSync(
    new URL("../db/migrations/006_chatbot.sql", import.meta.url),
    "utf8",
  )
    .replaceAll("`", "")
    .replace(/\r\n/g, "\n");

  test("creates both chat tables safely and idempotently", () => {
    assert.match(sql, /CREATE TABLE IF NOT EXISTS chat_sessions/);
    assert.match(sql, /CREATE TABLE IF NOT EXISTS chat_messages/);
  });

  test("keeps the indexes and cascading foreign keys the service relies on", () => {
    assert.match(sql, /idx_chat_sessions_user_updated\s*\(user_id, updated_at\)/);
    assert.match(sql, /idx_chat_messages_session_created\s*\(session_id, created_at\)/);
    const cascades = sql.match(/ON DELETE CASCADE/g) || [];
    assert.equal(cascades.length, 3, "sessions->users, messages->sessions, messages->users");
    assert.match(sql, /role\s+ENUM\('user',\s*'assistant'\)/);
  });
});

describe("saving an exchange", () => {
  test("creates the conversation and saves both messages in one transaction", async () => {
    const result = await send(ada, "How do React hooks work?");

    assert.equal(result.sessionId, 1);
    assert.equal(result.model, "mock-model");
    assert.equal(typeof result.sessionId, "number");
    assert.deepEqual(
      mem.state.messages.map((m) => [m.role, m.content, m.model_name]),
      [
        ["user", "How do React hooks work?", null],
        ["assistant", "Hooks let components keep state.", "mock-model"],
      ],
    );
    assert.equal(mem.state.sessions[0].title, "How do React hooks work?");
    assert.deepEqual(mem.log, { transactions: 1, commits: 1, rollbacks: 0, released: 1 });
  });

  test("a follow-up sees the earlier exchange, oldest first, with the new message separate", async () => {
    const first = await send(ada, "What is useState?", null, okReply("A state hook."));
    let seen;
    await send(ada, "And useEffect?", first.sessionId, async (input) => {
      seen = input;
      return { reply: "An effect hook.", model: "mock-model" };
    });

    assert.equal(seen.message, "And useEffect?");
    assert.deepEqual(seen.history, [
      { role: "user", content: "What is useState?" },
      { role: "assistant", content: "A state hook." },
    ]);
    assert.equal(mem.state.sessions.length, 1);
    assert.equal(mem.state.messages.length, 4);
  });

  test("does not hand the user's name to the assistant", async () => {
    let seen;
    await send(ada, "Hello", null, async (input) => {
      seen = input;
      return { reply: "Hi", model: "m" };
    });
    assert.deepEqual(Object.keys(seen).sort(), ["history", "message"]);
    assert.ok(!JSON.stringify(seen).includes("Ada"));
  });

  test("a conversation title is one clean line", async () => {
    await send(ada, "  Why does\n\nmy   loop\tnever stop?  ");
    assert.equal(mem.state.sessions[0].title, "Why does my loop never stop?");
  });

  test("a long title is capped at 255 characters without splitting an emoji", async () => {
    await send(ada, "😀".repeat(400));
    const title = mem.state.sessions[0].title;
    assert.equal(Array.from(title).length, 255);
    assert.ok(!/[\uD800-\uDBFF]$/.test(title), "must not end on half an emoji");
  });
});

describe("failed assistant requests leave nothing behind", () => {
  test("a failed first message creates no conversation and no messages", async () => {
    await assert.rejects(
      () =>
        send(ada, "Will this fail?", null, async () => {
          throw new ServiceUnavailableError("Gemini is rate limited or over quota.");
        }),
      /rate limited/,
    );
    assert.equal(mem.state.sessions.length, 0);
    assert.equal(mem.state.messages.length, 0);
    assert.equal(mem.log.transactions, 0, "nothing was even started");
  });

  test("a failed follow-up keeps the saved conversation unchanged and out of later context", async () => {
    const first = await send(ada, "Question one");
    await assert.rejects(
      () =>
        send(ada, "UNANSWERED follow-up", first.sessionId, async () => {
          throw new ServiceUnavailableError("down");
        }),
      /down/,
    );
    assert.equal(mem.state.messages.length, 2);

    let seen;
    await send(ada, "Question two", first.sessionId, async (input) => {
      seen = input;
      return { reply: "ok", model: "m" };
    });
    assert.ok(
      !seen.history.some((m) => m.content.includes("UNANSWERED")),
      "the failed message must not reach the assistant as context",
    );
    assert.equal(seen.history.length, 2);
  });

  test("an unexpected error becomes a generic 503 and does not leak its text", async () => {
    await assert.rejects(
      () =>
        send(ada, "Hi", null, async () => {
          throw new Error("secret internal detail key=abc123");
        }),
      (error) => {
        assert.ok(error instanceof ServiceUnavailableError);
        assert.ok(!error.message.includes("abc123"));
        assert.match(error.message, /temporarily unavailable/);
        return true;
      },
    );
  });

  test("if saving fails half way, the whole exchange is rolled back", async () => {
    mem.failNext("'assistant'", new Error("disk full"));
    await assert.rejects(() => send(ada, "Save me"), /disk full/);
    assert.equal(mem.state.sessions.length, 0, "no empty conversation");
    assert.equal(mem.state.messages.length, 0, "no lone user message");
    assert.equal(mem.log.rollbacks, 1);
    assert.equal(mem.log.released, 1, "the connection is always given back");
  });

  test("if the conversation is deleted while the assistant is answering, nothing is saved", async () => {
    const first = await send(ada, "Question one");
    await assert.rejects(
      () =>
        send(ada, "Question two", first.sessionId, async () => {
          await deleteChatSessionService({ user: ada, sessionId: first.sessionId });
          return { reply: "late", model: "m" };
        }),
      /Chat session not found/,
    );
    assert.equal(mem.state.sessions.length, 0);
    assert.equal(mem.state.messages.length, 0);
  });
});

describe("input checks", () => {
  test("rejects an empty message before any database work", async () => {
    await assert.rejects(() => send(ada, "   "), /Message is required/);
    assert.equal(mem.log.transactions, 0);
  });

  test("rejects a message longer than 2000 characters", async () => {
    await assert.rejects(() => send(ada, "x".repeat(2001)), /2000 characters or less/);
  });

  test("rejects a session id that is not a positive whole number", async () => {
    await assert.rejects(() => send(ada, "Hi", "abc"), /positive integer/);
    await assert.rejects(() => send(ada, "Hi", -3), /positive integer/);
  });

  test("session ids are numbers in every response", async () => {
    const { sessionId } = await send(ada, "Hi");
    const { sessions } = await listChatSessionsService({ user: ada });
    const { sessionId: readId } = await getChatSessionMessagesService({ user: ada, sessionId });
    assert.equal(typeof sessionId, "number");
    assert.equal(typeof sessions[0].session_id, "number");
    assert.equal(typeof readId, "number");
  });
});

describe("conversations belong to their owner", () => {
  test("another user cannot read, continue, rename or delete a conversation, and the assistant is never called", async () => {
    const { sessionId } = await send(ada, "Private question");
    let called = false;
    const spy = async () => {
      called = true;
      return { reply: "x", model: "m" };
    };

    await assert.rejects(
      () => getChatSessionMessagesService({ user: bob, sessionId }),
      /Chat session not found/,
    );
    await assert.rejects(() => send(bob, "Hi", sessionId, spy), /Chat session not found/);
    await assert.rejects(
      () => updateChatSessionService({ user: bob, sessionId, title: "Mine now" }),
      /Chat session not found/,
    );
    await assert.rejects(
      () => deleteChatSessionService({ user: bob, sessionId }),
      /Chat session not found/,
    );
    assert.equal(called, false);
    assert.equal(mem.state.messages.length, 2, "Ada's messages are untouched");
    assert.equal((await listChatSessionsService({ user: bob })).sessions.length, 0);
    assert.equal((await listChatSessionsService({ user: ada })).sessions.length, 1);
  });
});

describe("history, rename, archive and delete", () => {
  test("lists the newest conversation first", async () => {
    await send(ada, "First topic");
    await send(ada, "Second topic");
    const { sessions } = await listChatSessionsService({ user: ada });
    assert.deepEqual(sessions.map((s) => s.title), ["Second topic", "First topic"]);
  });

  test("opening a long conversation returns the newest 500 messages, oldest first", async () => {
    const { sessionId } = await send(ada, "Start");
    for (let i = 3; i <= 520; i += 1) {
      mem.state.messages.push({
        message_id: i,
        session_id: sessionId,
        user_id: 7,
        role: i % 2 ? "user" : "assistant",
        content: `message ${i}`,
        model_name: null,
        created_at: i,
      });
    }
    mem.state.nextMessageId = 521;

    const { messages, total } = await getChatSessionMessagesService({ user: ada, sessionId });
    assert.equal(total, 500);
    assert.equal(messages.length, 500);
    assert.equal(messages[0].message_id, 21, "the oldest 20 are the ones left out");
    assert.equal(messages.at(-1).message_id, 520, "the newest message is included");
    assert.ok(messages.every((m, i) => i === 0 || m.message_id > messages[i - 1].message_id));
  });

  test("rename trims it to one line and rejects an empty title", async () => {
    const { sessionId } = await send(ada, "Old title");
    const renamed = await updateChatSessionService({
      user: ada,
      sessionId,
      title: "  New\ntitle \n here ",
    });
    assert.equal(renamed.title, "New title here");

    await assert.rejects(
      () => updateChatSessionService({ user: ada, sessionId, title: " \n " }),
      /between 1 and 255/,
    );
    await assert.rejects(
      () => updateChatSessionService({ user: ada, sessionId }),
      /At least one field/,
    );
  });

  test("archived conversations are hidden unless asked for", async () => {
    const { sessionId } = await send(ada, "Archive me");
    await updateChatSessionService({ user: ada, sessionId, isArchived: true });

    assert.equal((await listChatSessionsService({ user: ada })).sessions.length, 0);
    const all = await listChatSessionsService({ user: ada, includeArchived: true });
    assert.equal(all.sessions.length, 1);

    await updateChatSessionService({ user: ada, sessionId, isArchived: false });
    assert.equal((await listChatSessionsService({ user: ada })).sessions.length, 1);
  });

  test("deleting a conversation removes its messages too", async () => {
    const { sessionId } = await send(ada, "Delete me");
    const result = await deleteChatSessionService({ user: ada, sessionId });
    assert.deepEqual(result, { sessionId, deleted: true });
    assert.equal(mem.state.sessions.length, 0);
    assert.equal(mem.state.messages.length, 0);
    await assert.rejects(
      () => deleteChatSessionService({ user: ada, sessionId }),
      /Chat session not found/,
    );
  });
});
