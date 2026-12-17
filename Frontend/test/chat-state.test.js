import test from "node:test";
import assert from "node:assert/strict";

import {
  MAX_MESSAGES_SHOWN,
  isCurrentConversation,
  nextFocusIndex,
  normalizeSessions,
  removeSession,
  sessionLabel,
  toAnnouncement,
  toDisplayMessages,
  toSessionId,
  toSingleLine,
  withoutMessage,
} from "../src/pages/Chat/chatState.js";

test("session ids are always numbers, never strings", () => {
  assert.equal(toSessionId("5"), 5);
  assert.equal(toSessionId(5), 5);
  assert.equal(toSessionId(" 7 "), 7);
  for (const bad of ["", null, undefined, "abc", 0, -1, 1.5, "1.5", NaN]) {
    assert.equal(toSessionId(bad), null, `${String(bad)} is not a conversation`);
  }
});

test("rows from the server get numeric ids and bad rows are dropped", () => {
  const rows = normalizeSessions([
    { session_id: "3", title: "a" },
    { session_id: 4, title: "b" },
    { session_id: "x", title: "bad" },
    null,
  ]);
  assert.deepEqual(rows.map((r) => r.session_id), [3, 4]);
  assert.deepEqual(normalizeSessions(undefined), []);
});

test("deleting from the history list works for the string a <select> gives", () => {
  // This is the bug: the select gives "2" but the list holds the number 2.
  const sessions = [{ session_id: 1 }, { session_id: 2 }, { session_id: 3 }];
  assert.deepEqual(removeSession(sessions, "2").map((r) => r.session_id), [1, 3]);
  assert.deepEqual(removeSession(sessions, 2).map((r) => r.session_id), [1, 3]);
  assert.equal(removeSession(sessions, 99).length, 3);
  assert.equal(removeSession(sessions, null).length, 3, "no id removes nothing");
});

test("a title with line breaks becomes one line", () => {
  assert.equal(toSingleLine("  Why does\n\nmy   loop\tstop? "), "Why does my loop stop?");
  assert.equal(sessionLabel({ session_id: 9, title: "A\nB" }), "A B");
  assert.equal(sessionLabel({ session_id: 9, title: "  " }), "Conversation 9");
  assert.equal(sessionLabel({ session_id: 9, title: null }), "Conversation 9");
});

test("a late reply is only shown in the conversation it was sent from", () => {
  let token = 0; // goes up whenever the visible conversation changes
  const sentUnder = token;
  assert.equal(isCurrentConversation(sentUnder, token), true, "still the same chat");

  token += 1; // the person started a new chat, or opened another one
  assert.equal(isCurrentConversation(sentUnder, token), false, "reply must be dropped");

  // A message sent after the switch is for the new conversation.
  const sentLater = token;
  assert.equal(isCurrentConversation(sentLater, token), true);
  assert.equal(isCurrentConversation(sentUnder, token), false, "the old one stays stale");
});

test("a failed message is taken out of the chat by its own id only", () => {
  const messages = [
    { key: "welcome", role: "assistant", content: "hi" },
    { key: "local-1", localId: "local-1", role: "user", content: "kept" },
    { key: "local-2", localId: "local-2", role: "user", content: "failed" },
  ];
  assert.deepEqual(
    withoutMessage(messages, "local-2").map((m) => m.content),
    ["hi", "kept"],
  );
  assert.equal(withoutMessage(messages, "nope").length, 3);
});

test("saved messages are shown with stable keys and a safe role", () => {
  const shown = toDisplayMessages([
    { message_id: 1, role: "user", content: "q" },
    { message_id: 2, role: "assistant", content: "a" },
    { message_id: 3, role: "weird", content: null },
  ]);
  assert.deepEqual(shown.map((m) => m.key), ["saved-1", "saved-2", "saved-3"]);
  assert.deepEqual(shown.map((m) => m.role), ["user", "assistant", "user"]);
  assert.equal(shown[2].content, "");
  assert.deepEqual(toDisplayMessages(undefined), []);
});

test("the newest-500 note appears exactly at the server's limit", () => {
  assert.equal(MAX_MESSAGES_SHOWN, 500);
});

test("the screen-reader announcement is one short line", () => {
  assert.equal(toAnnouncement("Line one\n\nline   two"), "Assistant replied: Line one line two");
  const long = toAnnouncement("x".repeat(900));
  assert.ok(long.endsWith("…"));
  assert.ok(long.length < 560);
});

test("Tab stays inside the dialog: wraps at both ends", () => {
  assert.equal(nextFocusIndex(5, 4, false), 0, "Tab on the last item goes to the first");
  assert.equal(nextFocusIndex(5, 0, true), 4, "Shift+Tab on the first goes to the last");
  assert.equal(nextFocusIndex(5, 2, false), 3);
  assert.equal(nextFocusIndex(5, 2, true), 1);
  assert.equal(nextFocusIndex(5, -1, false), 0, "focus outside comes back in");
  assert.equal(nextFocusIndex(5, -1, true), 4);
  assert.equal(nextFocusIndex(0, -1, false), -1, "nothing to focus");
});
