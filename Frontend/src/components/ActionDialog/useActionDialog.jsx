import { useCallback, useEffect, useRef, useState } from "react";
import ActionDialog from "./ActionDialog.jsx";

// const [dialog, ask] = useActionDialog();
// Render {dialog} once in the component, then:
//   const values = await ask({ title, message, confirmLabel, tone, fields, action });
// `values` holds the cleaned field values ({} for a plain confirmation), or
// null when the person cancels. When `action` is given the dialog stays open
// while it runs and shows any error it throws, resolving only on success.
export default function useActionDialog() {
  const [request, setRequest] = useState(null);
  const resolverRef = useRef(null);

  const ask = useCallback((config) => {
    // A new request replaces an unanswered one, which counts as cancelled.
    resolverRef.current?.(null);
    return new Promise((resolve) => {
      resolverRef.current = resolve;
      setRequest({ config, key: Date.now() + Math.random() });
    });
  }, []);

  const close = useCallback((result) => {
    const resolve = resolverRef.current;
    resolverRef.current = null;
    setRequest(null);
    resolve?.(result);
  }, []);

  useEffect(() => () => resolverRef.current?.(null), []);

  const dialog = request ? (
    <ActionDialog key={request.key} config={request.config} onClose={close} />
  ) : null;

  return [dialog, ask];
}
