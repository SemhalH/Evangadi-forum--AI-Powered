// Page-size choices shared by every paginated screen. They match the backend,
// which accepts only these limits.
export const PAGE_SIZE_OPTIONS = [10, 20, 50];
export const DEFAULT_PAGE_SIZE = PAGE_SIZE_OPTIONS[0];

/** A positive whole page number, or 1 for anything else (e.g. `?page=abc`). */
export function parsePage(value) {
  const parsed = Number.parseInt(value, 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : 1;
}

/** An allowed page size, or the default for anything else. */
export function parseLimit(value) {
  const parsed = Number.parseInt(value, 10);
  return PAGE_SIZE_OPTIONS.includes(parsed) ? parsed : DEFAULT_PAGE_SIZE;
}

/**
 * Which pagination controls are worth showing.
 * - Nothing when there are no results or everything fits on one page.
 * - The page-size picker only when there are more results than the smallest
 *   size (with fewer, every choice looks the same).
 */
export function visibleControls({
  totalItems = 0,
  totalPages = 0,
  limitOptions = PAGE_SIZE_OPTIONS,
  canChangeLimit = true,
} = {}) {
  const showPages = totalPages > 1;
  const showLimit =
    canChangeLimit &&
    Array.isArray(limitOptions) &&
    limitOptions.length > 0 &&
    totalItems > Math.min(...limitOptions);
  return {
    showPages,
    showLimit,
    visible: totalItems > 0 && (showPages || showLimit),
  };
}

/** The last page for `totalItems` items (1 when there are none). */
export function lastPageFor(totalItems, limit) {
  const items = Math.max(0, Number(totalItems) || 0);
  return Math.max(1, Math.ceil(items / parseLimit(limit)));
}

/**
 * Copies `params` with page/limit set. Page 1 and the default size are left
 * out so default URLs stay clean (`?page=1` is the same as no page).
 */
export function withPageParams(params, { page, limit, pageKey = "page", limitKey = "limit" }) {
  const next = new URLSearchParams(params);
  if (page === undefined || page <= 1) next.delete(pageKey);
  else next.set(pageKey, String(page));
  if (limit !== undefined) {
    if (limit === DEFAULT_PAGE_SIZE) next.delete(limitKey);
    else next.set(limitKey, String(limit));
  }
  return next;
}

/**
 * After an item is removed locally (its page could not be re-read), the
 * pagination block should still add up.
 */
export function metaWithoutOneItem(meta) {
  if (!meta) return meta;
  const totalItems = Math.max(0, (meta.totalItems || 0) - 1);
  const totalPages = totalItems > 0 ? Math.ceil(totalItems / meta.limit) : 0;
  const currentPage = totalPages > 0 ? Math.min(meta.currentPage, totalPages) : 1;
  return {
    ...meta,
    totalItems,
    totalPages,
    currentPage,
    hasNextPage: currentPage < totalPages,
    hasPreviousPage: currentPage > 1,
  };
}
