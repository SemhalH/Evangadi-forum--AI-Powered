import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  cleanValues,
  initialValues,
  validateValues,
} from "./actionDialogModel.js";
import styles from "./ActionDialog.module.css";

const FOCUSABLE =
  'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [href], [tabindex]:not([tabindex="-1"])';

// An accessible in-page dialog used in place of window.alert/confirm/prompt.
// It is rendered by useActionDialog; see that hook for how callers open it.
export default function ActionDialog({ config, onClose }) {
  const {
    title,
    message,
    confirmLabel = "Confirm",
    cancelLabel = "Cancel",
    busyLabel = "Working...",
    tone = "primary",
    fields = [],
    action,
  } = config;

  const [values, setValues] = useState(() => initialValues(fields));
  const [errors, setErrors] = useState({});
  const [submitError, setSubmitError] = useState("");
  const [busy, setBusy] = useState(false);
  const dialogRef = useRef(null);
  const cancelRef = useRef(null);
  const submitRef = useRef(null);
  const id = useId();
  const titleId = `${id}-title`;
  const messageId = `${id}-message`;

  useEffect(() => {
    const opener = document.activeElement;
    const dialog = dialogRef.current;
    // Forms start in their first field; plain confirmations start on Cancel so
    // a stray Enter never confirms a destructive action.
    const first = fields.length
      ? dialog?.querySelector("input, select, textarea")
      : cancelRef.current;
    first?.focus();
    return () => {
      if (opener && typeof opener.focus === "function" && opener.isConnected) {
        opener.focus();
      }
    };
    // Focus is set once when the dialog opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The buttons are disabled while the action runs, which drops focus to the
  // page. When it fails, bring focus back so Esc, Tab and a retry still work.
  useEffect(() => {
    if (busy || !submitError) return;
    const dialog = dialogRef.current;
    if (dialog && !dialog.contains(document.activeElement)) {
      (submitRef.current || dialog).focus();
    }
  }, [busy, submitError]);

  const cancel = () => {
    if (!busy) onClose(null);
  };

  const handleKeyDown = (event) => {
    // Keep keys inside this dialog from reaching dialogs or pages behind it.
    event.stopPropagation();
    if (event.key === "Escape") {
      event.preventDefault();
      cancel();
      return;
    }
    if (event.key !== "Tab") return;
    const focusable = [
      ...(dialogRef.current?.querySelectorAll(FOCUSABLE) || []),
    ];
    if (!focusable.length) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };

  const updateValue = (name, value) => {
    setValues((current) => ({ ...current, [name]: value }));
    setErrors((current) => {
      if (!current[name]) return current;
      const next = { ...current };
      delete next[name];
      return next;
    });
    setSubmitError("");
  };

  const handleSubmit = async (event) => {
    event.preventDefault();
    if (busy) return;
    const nextErrors = validateValues(fields, values);
    setErrors(nextErrors);
    const invalid = fields.find((field) => nextErrors[field.name]);
    if (invalid) {
      dialogRef.current?.querySelector(`[name="${invalid.name}"]`)?.focus();
      return;
    }
    const cleaned = cleanValues(fields, values);
    if (!action) {
      onClose(cleaned);
      return;
    }
    setBusy(true);
    setSubmitError("");
    try {
      await action(cleaned);
      onClose(cleaned);
    } catch (error) {
      setBusy(false);
      setSubmitError(
        error?.message || "Something went wrong. Please try again.",
      );
    }
  };

  const renderField = (field) => {
    const fieldId = `${id}-${field.name}`;
    const errorId = `${fieldId}-error`;
    const hintId = `${fieldId}-hint`;
    const describedBy =
      [field.hint ? hintId : "", errors[field.name] ? errorId : ""]
        .filter(Boolean)
        .join(" ") || undefined;
    const common = {
      id: fieldId,
      name: field.name,
      value: values[field.name] ?? "",
      onChange: (event) => updateValue(field.name, event.target.value),
      disabled: busy,
      "aria-invalid": errors[field.name] ? "true" : undefined,
      "aria-describedby": describedBy,
      "aria-required":
        field.required || field.confirmPhrase ? "true" : undefined,
      className: styles.actionDialog__input,
    };

    let control;
    if (field.type === "select") {
      control = (
        <select {...common}>
          {field.placeholder ? (
            <option value="">{field.placeholder}</option>
          ) : null}
          {field.options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      );
    } else if (field.type === "textarea") {
      control = (
        <textarea
          {...common}
          rows={field.rows || 3}
          placeholder={field.placeholder}
          maxLength={field.maxLength}
        />
      );
    } else {
      control = (
        <input
          {...common}
          type={field.type === "number" ? "number" : "text"}
          inputMode={field.type === "number" ? "numeric" : undefined}
          min={field.min}
          max={field.max}
          step={field.type === "number" ? 1 : undefined}
          placeholder={field.placeholder}
          maxLength={field.maxLength}
          autoComplete="off"
          spellCheck={field.confirmPhrase ? false : undefined}
        />
      );
    }

    return (
      <div key={field.name} className={styles.actionDialog__field}>
        <label htmlFor={fieldId} className={styles.actionDialog__label}>
          {field.label}
          {field.required || field.confirmPhrase ? null : (
            <span className={styles.actionDialog__optional}> (optional)</span>
          )}
        </label>
        {field.hint ? (
          <p id={hintId} className={styles.actionDialog__hint}>
            {field.hint}
          </p>
        ) : null}
        {control}
        {errors[field.name] ? (
          <p id={errorId} className={styles.actionDialog__fieldError}>
            {errors[field.name]}
          </p>
        ) : null}
      </div>
    );
  };

  return createPortal(
    <div
      className={styles.actionDialog__backdrop}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) cancel();
      }}
    >
      <div
        ref={dialogRef}
        className={styles.actionDialog}
        role={tone === "danger" ? "alertdialog" : "dialog"}
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={message ? messageId : undefined}
        tabIndex={-1}
        onKeyDown={handleKeyDown}
      >
        <form onSubmit={handleSubmit} noValidate>
          <h2 id={titleId} className={styles.actionDialog__title}>
            {title}
          </h2>
          {message ? (
            <div id={messageId} className={styles.actionDialog__message}>
              {message}
            </div>
          ) : null}
          {fields.map(renderField)}
          {submitError ? (
            <p role="alert" className={styles.actionDialog__submitError}>
              {submitError}
            </p>
          ) : null}
          <div className={styles.actionDialog__actions}>
            <button
              ref={cancelRef}
              type="button"
              className={styles.actionDialog__cancel}
              onClick={cancel}
              disabled={busy}
            >
              {cancelLabel}
            </button>
            <button
              ref={submitRef}
              type="submit"
              className={
                tone === "danger"
                  ? styles.actionDialog__danger
                  : styles.actionDialog__confirm
              }
              disabled={busy}
            >
              {busy ? busyLabel : confirmLabel}
            </button>
          </div>
        </form>
      </div>
    </div>,
    document.body,
  );
}
