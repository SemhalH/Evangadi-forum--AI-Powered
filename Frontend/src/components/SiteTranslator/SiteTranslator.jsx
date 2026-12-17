import { useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { ChevronDown, ChevronUp, Globe, Grip } from 'lucide-react';
import { translateTexts } from '../../services/translation/translation.service.js';
import { useAuth } from '../../contexts/AuthContext';
import {
  ANCHOR_SELECTOR,
  POSITION_KEY,
  SIGN_IN_MESSAGE,
  defaultTop,
  dropLegacyPositions,
  readSavedPosition,
  translationErrorMessage,
} from './translatorModel.js';
import styles from './SiteTranslator.module.css';

const LANGUAGES = [
  { code: 'am', name: 'Amharic' },
  { code: 'om', name: 'Afaan Oromo' },
  { code: 'en', name: 'English' },
];
const MAX_CHARS = 12_000;
const TRANSLATION_TIMEOUT_MS = 180_000;
const LANGUAGE_KEY = 'siteTranslationLanguage';

function readLanguage() {
  const saved = localStorage.getItem(LANGUAGE_KEY);
  return LANGUAGES.some(({ code }) => code === saved) ? saved : '';
}

function readPosition() {
  // Positions saved before the panel moved to the top are dropped (once).
  dropLegacyPositions(localStorage);
  return readSavedPosition(localStorage);
}

function collectTranslationItems() {
  const items = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentElement;
      if (!node.nodeValue?.trim() || !parent || parent.closest(
        'script, style, noscript, code, pre, [contenteditable="true"], [data-translate-control], [data-translate-name]'
      )) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  while (walker.nextNode()) {
    const node = walker.currentNode;
    items.push({
      node,
      attribute: null,
      read: () => node.nodeValue || '',
      source: () => node.nodeValue || '',
      write: (value) => { node.nodeValue = value; },
    });
  }

  const translatableAttributes = ['placeholder', 'title', 'aria-label', 'alt'];
  document.querySelectorAll('[placeholder], [title], [aria-label], [alt]').forEach((element) => {
    if (element.closest('script, style, noscript, code, pre, [contenteditable="true"], [data-translate-control]')) return;
    translatableAttributes.forEach((attribute) => {
      const value = element.getAttribute(attribute);
      if (value?.trim()) {
        items.push({
          node: element,
          attribute,
          read: () => element.getAttribute(attribute) || '',
          source: () => element.getAttribute(attribute) || '',
          write: (nextValue) => element.setAttribute(attribute, nextValue),
        });
      }
    });
  });

  document.querySelectorAll('[data-translate-name]').forEach((element) => {
    const originalName = element.getAttribute('data-translate-name') || '';
    items.push({
      node: element,
      attribute: '__initials',
      read: () => element.textContent || '',
      source: () => element.getAttribute('data-translate-name') || originalName,
      write: (translatedName) => {
        element.textContent = translatedName
          .trim()
          .split(/\s+/)
          .filter(Boolean)
          .map((part) => Array.from(part)[0] || '')
          .join('')
          .toLocaleUpperCase();
      },
    });
  });
  return items;
}

export default function SiteTranslator() {
  const location = useLocation();
  const { isAuthenticated } = useAuth();
  const signedOut = !isAuthenticated;
  const records = useRef([]);
  const generation = useRef(0);
  const dragStart = useRef(null);
  const [language, setLanguage] = useState(readLanguage);
  const [selectedLanguage, setSelectedLanguage] = useState(() => readLanguage() || 'am');
  const [collapsed, setCollapsed] = useState(Boolean(readLanguage()));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [retryCount, setRetryCount] = useState(0);
  const [position, setPosition] = useState(readPosition);
  const [anchorTop, setAnchorTop] = useState(null);
  const positionRef = useRef(position);

  function restoreCurrentPage() {
    records.current.forEach(({ node, original, write }) => {
      if (node.isConnected) write(original);
    });
    records.current = [];
  }

  function chooseLanguage(nextLanguage) {
    restoreCurrentPage();
    generation.current += 1;
    localStorage.setItem(LANGUAGE_KEY, nextLanguage);
    setLanguage(nextLanguage);
    setSelectedLanguage(nextLanguage);
    setError('');
    setCollapsed(true);
  }

  function showOriginal() {
    restoreCurrentPage();
    generation.current += 1;
    localStorage.removeItem(LANGUAGE_KEY);
    setLanguage('');
    setError('');
    setCollapsed(true);
  }

  // Default spot: just under the page header (the navbar, or the landing
  // header, which wraps to two rows on a phone). Measured, so it stays right
  // when the header changes size. Pages without a header use the CSS default.
  useEffect(() => {
    const measure = () => {
      // data-translator-anchor="mobile" only applies on a phone, where the
      // sign-in page stacks its brand above the form.
      const narrow = window.matchMedia('(max-width: 767px)').matches;
      const header = [...document.querySelectorAll(ANCHOR_SELECTOR)].find(
        (element) => narrow || element.dataset.translatorAnchor !== 'mobile',
      );
      setAnchorTop(defaultTop(header ? header.getBoundingClientRect().bottom : null));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(document.body);
    window.addEventListener('resize', measure);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [location.pathname]);

  // Translating is for signed-in users only (the server refuses everyone else).
  // On signing out, put the page back to its own text.
  useEffect(() => {
    if (signedOut) restoreCurrentPage();
  }, [signedOut]);

  useEffect(() => {
    if (!language || signedOut) return undefined;

    const currentGeneration = ++generation.current;
    let stopped = false;
    let running = false;
    let pending = false;
    let timedOut = false;
    let observer;
    let controller;
    let timeoutId;
    records.current = records.current.filter(({ node }) => node.isConnected);

    async function translateMissingNodes() {
      if (running) {
        pending = true;
        return;
      }
      running = true;
      controller = new AbortController();
      timedOut = false;
      timeoutId = window.setTimeout(() => {
        timedOut = true;
        pending = false;
        controller.abort();
        observer?.disconnect();
        setError('Translation took too long and was stopped. Select Retry to try again.');
      }, TRANSLATION_TIMEOUT_MS);
      setBusy(true);
      setError('');
      try {
        do {
          pending = false;
          records.current = records.current.filter((record) => {
            const currentValue = record.read();
            if (!record.node.isConnected) return false;
            const nameChanged = record.attribute === '__initials'
              && record.node.getAttribute('data-translate-name') !== record.sourceName;
            if (currentValue === record.translated && !nameChanged) return true;
            record.original = currentValue;
            return false;
          });
          const freshItems = collectTranslationItems().filter(
            (item) => !records.current.some(
              (record) => record.node === item.node && record.attribute === item.attribute,
            ),
          ).map((item) => ({ ...item, original: item.read(), source: item.source() }))
            .filter((item) => item.source.trim());
          const batches = [];
          let batch = [];
          let size = 0;
          for (const item of freshItems) {
            const value = item.source;
            if (value.length > MAX_CHARS) continue;
            if (batch.length === 80 || size + value.length > MAX_CHARS) {
              batches.push(batch);
              batch = [];
              size = 0;
            }
            batch.push(item);
            size += value.length;
          }
          if (batch.length) batches.push(batch);

          for (const group of batches) {
            const translatedValues = await translateTexts(
              group.map(({ source }) => source), language, { signal: controller.signal },
            );
            if (stopped || generation.current !== currentGeneration) return;
            if (!Array.isArray(translatedValues) || translatedValues.length !== group.length) {
              throw new Error('The translation service returned an incomplete page translation.');
            }
            group.forEach(({ node, attribute, original, read, write }, index) => {
              if (!node.isConnected) return;
              write(translatedValues[index]);
              records.current.push({
                node,
                attribute,
                original,
                translated: read(),
                sourceName: attribute === '__initials' ? node.getAttribute('data-translate-name') : null,
                read,
                write,
              });
            });
          }
        } while (pending && !stopped && generation.current === currentGeneration);
      } catch (requestError) {
        observer?.disconnect();
        // Stop here: without this the panel's own "Translating…" text change
        // would queue another request right after a failure.
        pending = false;
        if (!stopped) setError(timedOut
          ? 'Translation took too long and was stopped. Select Retry to try again.'
          : translationErrorMessage(requestError),
        );
      } finally {
        window.clearTimeout(timeoutId);
        running = false;
        if (!stopped) setBusy(false);
        if (pending && !stopped && generation.current === currentGeneration) {
          queueMicrotask(translateMissingNodes);
        }
      }
    }

    observer = new MutationObserver(() => {
      pending = true;
      translateMissingNodes();
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['placeholder', 'title', 'aria-label', 'alt', 'data-translate-name'],
    });
    translateMissingNodes();

    return () => {
      stopped = true;
      controller?.abort();
      window.clearTimeout(timeoutId);
      observer.disconnect();
    };
  }, [language, signedOut, location.pathname, location.search, location.hash, retryCount]);

  function startDrag(event) {
    if (event.target.closest('button, select')) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const panel = event.currentTarget.parentElement;
    // Start from where the panel is drawn now; its default spot comes from CSS.
    const rect = panel.getBoundingClientRect();
    dragStart.current = {
      pointerX: event.clientX,
      pointerY: event.clientY,
      x: positionRef.current?.x ?? rect.left,
      y: positionRef.current?.y ?? rect.top,
    };
  }

  function moveDrag(event) {
    if (!dragStart.current) return;
    const panel = event.currentTarget.parentElement;
    const nextPosition = {
      x: Math.max(8, Math.min(window.innerWidth - panel.offsetWidth - 8,
        dragStart.current.x + event.clientX - dragStart.current.pointerX)),
      y: Math.max(8, Math.min(window.innerHeight - panel.offsetHeight - 8,
        dragStart.current.y + event.clientY - dragStart.current.pointerY)),
    };
    positionRef.current = nextPosition;
    setPosition(nextPosition);
  }

  function endDrag() {
    if (dragStart.current && positionRef.current) {
      localStorage.setItem(POSITION_KEY, JSON.stringify(positionRef.current));
    }
    dragStart.current = null;
  }

  const activeLanguage = LANGUAGES.find(({ code }) => code === language);
  const panelStyle = position
    ? { left: position.x, top: position.y, right: 'auto', bottom: 'auto' }
    : anchorTop !== null ? { top: anchorTop } : undefined;

  return (
    <aside
      className={`${styles.translator} ${collapsed ? styles.collapsed : ''}`}
      style={panelStyle}
      data-translate-control
      aria-label="Website translation"
    >
      {collapsed ? (
        <div
          className={`${styles.dragHandle} ${styles.collapsedHandle}`}
          onPointerDown={startDrag}
          onPointerMove={moveDrag}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          title="Drag to move"
        >
          <Grip size={13} />
          <span className={styles.indicator}>
            <Globe size={14} />
            <span>{signedOut ? 'Sign in to translate' : error ? 'Translation failed' : activeLanguage ? `${activeLanguage.code.toUpperCase()} ${busy ? 'translating…' : 'translated'}` : 'Translate site'}</span>
          </span>
          <button className={styles.collapseButton} type="button" onClick={() => setCollapsed(false)} aria-label="Open site translation controls">
            <ChevronUp size={14} />
          </button>
        </div>
      ) : (
        <>
          <div
            className={styles.dragHandle}
            onPointerDown={startDrag}
            onPointerMove={moveDrag}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
            title="Drag to move"
          >
            <Grip size={14} />
            <span>Translate site</span>
            {busy && <span className={styles.status}>Translating…</span>}
            <button className={styles.collapseButton} type="button" onClick={() => setCollapsed(true)} aria-label="Collapse translation controls">
              <ChevronDown size={15} />
            </button>
          </div>
          <label className={styles.language}>
            <span className={styles.visuallyHidden}>Site language</span>
            <select value={selectedLanguage} onChange={(event) => setSelectedLanguage(event.target.value)} disabled={busy}>
              {LANGUAGES.map((item) => <option key={item.code} value={item.code}>{item.name}</option>)}
            </select>
          </label>
          <button className={styles.button} type="button" onClick={() => chooseLanguage(selectedLanguage)} disabled={signedOut || busy || language === selectedLanguage}>
            {language ? 'Apply language' : 'Translate site'}
          </button>
          {language && <button className={styles.originalButton} type="button" onClick={showOriginal} disabled={busy}>Show original</button>}
          {signedOut && <p className={styles.notice} role="status">{SIGN_IN_MESSAGE}</p>}
          {!signedOut && error && <p className={styles.error} role="alert">{error}</p>}
          {error && !signedOut && <button className={styles.retryButton} type="button" onClick={() => { setError(''); setRetryCount((count) => count + 1); }}>Retry</button>}
        </>
      )}
    </aside>
  );
}
