import {
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  Bot,
  MessageCircle,
  Minimize2,
  Plus,
  Send,
  Trash2,
  X,
} from "lucide-react";
import { chatService } from "../../services/chat/chat.service.js";
import RagAnswerBody from "../../components/RagAnswerBody/RagAnswerBody.jsx";
import useActionDialog from "../../components/ActionDialog/useActionDialog.jsx";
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
  withoutMessage,
} from "./chatState.js";
import styles from "./Chat.module.css";

const INITIAL_MESSAGE = {
  key: "welcome",
  role: "assistant",
  content:
    "Hi! I’m your programming assistant. Ask me about JavaScript, React, Node.js, Express, MySQL, HTML, CSS, debugging, or forum help.",
};

const FOCUSABLE =
  'button:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])';

// On a phone the widget fills the screen, so it behaves as a real modal dialog.
const MOBILE_QUERY = "(max-width: 767px)";
const subscribeToMobile = (onChange) => {
  const media = window.matchMedia(MOBILE_QUERY);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
};
const getIsMobile = () => window.matchMedia(MOBILE_QUERY).matches;
const useIsMobile = () =>
  useSyncExternalStore(subscribeToMobile, getIsMobile, () => false);

export default function Chat() {
  const [isOpen, setIsOpen] = useState(false);
  const [sessions, setSessions] = useState([]);
  const [activeSessionId, setActiveSessionId] = useState(null);
  const [messages, setMessages] = useState([INITIAL_MESSAGE]);
  const [truncated, setTruncated] = useState(false);
  const [input, setInput] = useState("");
  const [loadingSessions, setLoadingSessions] = useState(false);
  const [sessionsError, setSessionsError] = useState("");
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  // The text of a message that failed to send, so "Retry" can send it again.
  const [failedText, setFailedText] = useState("");
  const [announcement, setAnnouncement] = useState("");

  const isMobile = useIsMobile();
  const titleId = useId();
  const dialogRef = useRef(null);
  const launcherRef = useRef(null);
  const textareaRef = useRef(null);
  const messagesEndRef = useRef(null);
  const openedOnceRef = useRef(false);
  // Goes up whenever the conversation on screen changes. A reply is shown only
  // if the number is still the one it was sent under.
  const conversationRef = useRef(0);
  // Goes up for every "open this conversation" request; only the latest wins.
  const loadRef = useRef(0);
  const sessionsRequestRef = useRef(0);
  const localIdRef = useRef(0);
  const [dialog, askDialog] = useActionDialog();

  /** Loads the history list. `silent` refreshes in the background. */
  const loadSessions = async ({ silent = false } = {}) => {
    const requestId = ++sessionsRequestRef.current;
    if (!silent) {
      setLoadingSessions(true);
      setSessionsError("");
    }
    try {
      const rows = normalizeSessions(await chatService.getSessions());
      if (requestId !== sessionsRequestRef.current) return;
      setSessions(rows);
      setSessionsError("");
    } catch (err) {
      if (requestId !== sessionsRequestRef.current) return;
      // A failed background refresh keeps the list that is already shown.
      if (!silent) setSessionsError(err.message);
    } finally {
      if (requestId === sessionsRequestRef.current) setLoadingSessions(false);
    }
  };

  // Screen position and focus ---------------------------------------------

  useEffect(() => {
    if (!isOpen) return;
    const reduceMotion = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    messagesEndRef.current?.scrollIntoView({
      behavior: reduceMotion ? "auto" : "smooth",
    });
  }, [messages, sending, isOpen]);

  // Opening puts the cursor in the message box; minimizing or closing hands
  // focus back to the launcher button the person came from.
  useEffect(() => {
    if (isOpen) {
      openedOnceRef.current = true;
      textareaRef.current?.focus();
    } else if (openedOnceRef.current) {
      launcherRef.current?.focus();
    }
  }, [isOpen]);

  // A disabled box loses focus while a message is sent; give it back only if
  // focus was not moved somewhere else on purpose.
  useEffect(() => {
    if (!isOpen || sending || loadingMessages) return;
    const active = document.activeElement;
    if (!active || active === document.body) textareaRef.current?.focus();
  }, [isOpen, sending, loadingMessages]);

  // The full-screen phone layout must not scroll the page behind it.
  useEffect(() => {
    if (!isOpen || !isMobile) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previous;
    };
  }, [isOpen, isMobile]);

  // Opening, minimizing, closing --------------------------------------------

  const openWidget = () => {
    setIsOpen(true);
    // The history is fetched when the widget is opened, not on every page load.
    void loadSessions({ silent: sessions.length > 0 });
  };

  /** Hides the window and keeps the conversation and any typed text. */
  const minimize = () => setIsOpen(false);

  /** Shows an empty new chat. Saved conversations stay in the history list. */
  const resetConversation = () => {
    conversationRef.current += 1;
    loadRef.current += 1;
    setActiveSessionId(null);
    setMessages([INITIAL_MESSAGE]);
    setTruncated(false);
    setInput("");
    setError("");
    setFailedText("");
    setSending(false);
    setLoadingMessages(false);
  };

  /** Hides the window and ends this chat view (history is not deleted). */
  const closeWidget = () => {
    resetConversation();
    setAnnouncement("");
    setIsOpen(false);
  };

  const handleDialogKeyDown = (event) => {
    if (event.key === "Escape") {
      // Leave Escape to the history list (it closes its own pop-up) and to
      // text composition.
      if (event.nativeEvent.isComposing || event.target.tagName === "SELECT") {
        return;
      }
      event.stopPropagation();
      minimize();
      return;
    }

    // Only the phone layout is modal, so only there Tab must not leave it.
    if (event.key === "Tab" && isMobile && dialogRef.current) {
      const items = Array.from(dialogRef.current.querySelectorAll(FOCUSABLE));
      const index = items.indexOf(document.activeElement);
      const atEdge = event.shiftKey
        ? index <= 0
        : index === -1 || index === items.length - 1;
      if (atEdge) {
        const target = nextFocusIndex(items.length, index, event.shiftKey);
        if (target !== -1) {
          event.preventDefault();
          items[target].focus();
        }
      }
    }
  };

  // Conversations -------------------------------------------------------------

  const openSession = async (value) => {
    const id = toSessionId(value);
    if (id === null) {
      resetConversation();
      return;
    }
    if (id === activeSessionId) return;

    const loadId = ++loadRef.current;
    setLoadingMessages(true);
    setError("");
    setFailedText("");
    try {
      const rows = await chatService.getMessages(id);
      if (loadRef.current !== loadId) return; // another choice was made since
      conversationRef.current += 1;
      setActiveSessionId(id);
      setMessages(rows.length ? toDisplayMessages(rows) : [INITIAL_MESSAGE]);
      setTruncated(rows.length >= MAX_MESSAGES_SHOWN);
      setSending(false);
    } catch (err) {
      if (loadRef.current !== loadId) return;
      setError(err.message);
      if (err.status === 404) void loadSessions({ silent: true });
    } finally {
      if (loadRef.current === loadId) setLoadingMessages(false);
    }
  };

  const deleteSession = async () => {
    const id = activeSessionId;
    if (!id) return;

    const token = conversationRef.current;
    setError("");
    const confirmed = await askDialog({
      title: "Delete this conversation?",
      message:
        "This conversation and all of its messages will be deleted permanently. This cannot be undone.",
      confirmLabel: "Delete conversation",
      busyLabel: "Deleting...",
      tone: "danger",
      action: async () => {
        try {
          await chatService.deleteSession(id);
        } catch (err) {
          // 404 means it is already gone, which is what was asked for.
          if (err.status !== 404) {
            throw new Error(
              err.message || "Unable to delete this conversation.",
              { cause: err },
            );
          }
        }
      },
    });
    if (!confirmed) return;
    setSessions((rows) => removeSession(rows, id));
    if (isCurrentConversation(token, conversationRef.current)) {
      resetConversation();
    }
    void loadSessions({ silent: true });
  };

  const sendText = async (rawText) => {
    const text = rawText.trim();
    if (!text || sending || loadingMessages) return;

    const token = conversationRef.current;
    const sessionIdAtSend = activeSessionId;
    const localId = `local-${++localIdRef.current}`;

    setSending(true);
    setError("");
    setFailedText("");
    setInput((current) => (current.trim() === text ? "" : current));
    setMessages((rows) => [
      ...rows,
      { key: localId, localId, role: "user", content: text },
    ]);

    try {
      const result = await chatService.sendMessage({
        message: text,
        sessionId: sessionIdAtSend,
      });
      // If the person moved to another chat meanwhile, the reply is already
      // saved on the server; it is not shown in the wrong conversation.
      if (isCurrentConversation(token, conversationRef.current)) {
        const savedId = toSessionId(result.sessionId);
        if (savedId) setActiveSessionId(savedId);
        const reply = String(result.reply ?? "");
        setMessages((rows) => [
          ...rows,
          { key: `reply-${localId}`, role: "assistant", content: reply },
        ]);
        setAnnouncement(toAnnouncement(reply));
      }
      void loadSessions({ silent: true });
    } catch (err) {
      if (isCurrentConversation(token, conversationRef.current)) {
        // Nothing was saved, so take the message back out of the chat and
        // put the text back in the box.
        setMessages((rows) => withoutMessage(rows, localId));
        setInput((current) => current || text);
        if (err.status !== 404) setFailedText(text);
        setError(err.message);
      }
    } finally {
      if (isCurrentConversation(token, conversationRef.current)) {
        setSending(false);
      }
    }
  };

  const handleSubmit = (event) => {
    event.preventDefault();
    void sendText(input);
  };

  const showActiveFallbackOption =
    activeSessionId !== null &&
    !sessions.some((session) => session.session_id === activeSessionId);

  return (
    <div
      className={`${styles.widget} ${isOpen ? styles.widgetOpen : ""}`}
      data-chat-widget
    >
      {/* Always present, so replies are announced even while minimized. */}
      <div
        className={styles.srOnly}
        role="status"
        aria-live="polite"
        aria-atomic="true"
      >
        {announcement}
      </div>

      {isOpen && (
        <section
          ref={dialogRef}
          className={styles.window}
          role="dialog"
          aria-modal={isMobile ? "true" : "false"}
          aria-labelledby={titleId}
          onKeyDown={handleDialogKeyDown}
        >
          <header className={styles.header}>
            <div className={styles.headerIdentity}>
              <span className={styles.headerIcon} aria-hidden>
                <Bot size={18} />
              </span>
              <div>
                <h2 id={titleId}>Evangadi AI Assistant</h2>
                <p>Programming support</p>
              </div>
            </div>
            <div className={styles.headerActions}>
              <button
                type="button"
                onClick={resetConversation}
                aria-label="Start new chat"
                title="New chat"
              >
                <Plus size={17} />
              </button>
              <button
                type="button"
                onClick={minimize}
                aria-label="Minimize chat"
                title="Minimize (keeps this conversation)"
              >
                <Minimize2 size={17} />
              </button>
              <button
                type="button"
                onClick={closeWidget}
                aria-label="Close chat"
                title="Close (saved conversations stay in your history)"
              >
                <X size={18} />
              </button>
            </div>
          </header>

          <div className={styles.historyBar}>
            <MessageCircle size={15} aria-hidden="true" />
            {loadingSessions ? (
              <span className={styles.historyState}>
                Loading conversations…
              </span>
            ) : sessionsError ? (
              <span className={styles.historyError}>
                <span>{sessionsError}</span>
                <button
                  type="button"
                  className={styles.retry}
                  onClick={() => void loadSessions()}
                >
                  Retry
                </button>
              </span>
            ) : (
              <select
                value={activeSessionId ?? ""}
                onChange={(event) => void openSession(event.target.value)}
                disabled={loadingMessages}
                aria-label="Open conversation"
              >
                <option value="">New conversation</option>
                {showActiveFallbackOption && (
                  <option value={activeSessionId}>Current conversation</option>
                )}
                {sessions.map((session) => (
                  <option key={session.session_id} value={session.session_id}>
                    {sessionLabel(session)}
                  </option>
                ))}
              </select>
            )}
            {activeSessionId !== null && (
              <button
                type="button"
                className={styles.historyDelete}
                onClick={() => void deleteSession()}
                aria-label="Delete conversation"
                title="Delete conversation"
              >
                <Trash2 size={14} />
              </button>
            )}
          </div>

          <div className={styles.conversation}>
            <div className={styles.messages} aria-busy={loadingMessages}>
              {loadingMessages ? (
                <p className={styles.state}>Loading conversation…</p>
              ) : (
                <>
                  {truncated && (
                    <p className={styles.note}>
                      Showing the latest {MAX_MESSAGES_SHOWN} messages.
                    </p>
                  )}
                  {messages.map((message) => (
                    <article
                      key={message.key}
                      className={`${styles.message} ${
                        message.role === "assistant"
                          ? styles.assistant
                          : styles.user
                      }`}
                    >
                      {message.role === "assistant" && (
                        <div className={styles.avatar} aria-hidden>
                          <Bot size={15} />
                        </div>
                      )}
                      <div className={styles.bubble}>
                        {message.role === "assistant" ? (
                          <RagAnswerBody>{message.content}</RagAnswerBody>
                        ) : (
                          <p>{message.content}</p>
                        )}
                      </div>
                    </article>
                  ))}
                </>
              )}

              {sending && (
                <article className={`${styles.message} ${styles.assistant}`}>
                  <div className={styles.avatar} aria-hidden>
                    <Bot size={15} />
                  </div>
                  <div
                    className={`${styles.bubble} ${styles.typing}`}
                    role="status"
                  >
                    Thinking<span>.</span>
                    <span>.</span>
                    <span>.</span>
                  </div>
                </article>
              )}
              <div ref={messagesEndRef} />
            </div>

            {error && (
              <div className={styles.error} role="alert">
                <span>{error}</span>
                {failedText && (
                  <button
                    type="button"
                    className={styles.retry}
                    onClick={() => void sendText(failedText)}
                    disabled={sending}
                  >
                    Retry
                  </button>
                )}
              </div>
            )}

            <form className={styles.composer} onSubmit={handleSubmit}>
              <textarea
                ref={textareaRef}
                value={input}
                onChange={(event) => setInput(event.target.value)}
                onKeyDown={(event) => {
                  if (
                    event.key === "Enter" &&
                    !event.shiftKey &&
                    !event.nativeEvent.isComposing
                  ) {
                    event.preventDefault();
                    event.currentTarget.form?.requestSubmit();
                  }
                }}
                placeholder="Ask a programming question…"
                maxLength={2000}
                disabled={sending || loadingMessages}
                rows={2}
                aria-label="Chat message"
              />
              <button
                type="submit"
                disabled={sending || loadingMessages || !input.trim()}
                aria-label="Send message"
                title="Send message"
              >
                <Send size={17} />
              </button>
            </form>
          </div>
        </section>
      )}

      <button
        ref={launcherRef}
        type="button"
        className={`${styles.launcher} ${isOpen ? styles.launcherHidden : ""}`}
        onClick={openWidget}
        aria-label="Open Evangadi AI Assistant"
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        title="Evangadi AI Assistant"
      >
        <Bot size={22} aria-hidden="true" />
        <span className={styles.launcherLabel}>Evangadi AI Assistant</span>
      </button>
      {dialog}
    </div>
  );
}
