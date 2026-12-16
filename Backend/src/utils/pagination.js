import { query } from "express-validator";

export const DEFAULT_PAGE = 1;
export const DEFAULT_LIMIT = 10;
export const ALLOWED_LIMITS = Object.freeze([10, 20, 50]);

/** Turns raw query values into a safe page number and an allowed page size. */
export const normalizePagination = ({ page, limit } = {}) => {
  const parsedPage = Number.parseInt(page, 10);
  const parsedLimit = Number.parseInt(limit, 10);

  return {
    page:
      Number.isInteger(parsedPage) && parsedPage > 0
        ? parsedPage
        : DEFAULT_PAGE,
    limit: ALLOWED_LIMITS.includes(parsedLimit) ? parsedLimit : DEFAULT_LIMIT,
  };
};

/**
 * Builds the pagination block of a response. A page past the end is moved to
 * the last page; an empty result is "page 1 of 0".
 */
export const buildPaginationMeta = ({ page, limit, totalItems }) => {
  const totalPages = totalItems > 0 ? Math.ceil(totalItems / limit) : 0;
  const currentPage =
    totalPages > 0 ? Math.min(Math.max(page, 1), totalPages) : DEFAULT_PAGE;

  return {
    currentPage,
    limit,
    totalItems,
    totalPages,
    hasNextPage: currentPage < totalPages,
    hasPreviousPage: currentPage > 1,
  };
};

/**
 * Counts the rows first, then returns one page of them.
 * `fetchPage(limit, offset)` runs the page query, so the caller keeps its own SQL.
 */
export const paginate = async ({ page, limit, countRows, fetchPage }) => {
  const pagination = normalizePagination({ page, limit });
  const totalItems = Number(await countRows());
  const meta = buildPaginationMeta({
    page: pagination.page,
    limit: pagination.limit,
    totalItems,
  });
  const rows =
    totalItems > 0
      ? await fetchPage(meta.limit, (meta.currentPage - 1) * meta.limit)
      : [];

  return { rows, meta };
};

/** `page` and `limit` query-string rules shared by every paginated route. */
export const paginationQueryRules = () => [
  query("page")
    .optional()
    .isInt({ min: 1 })
    .withMessage("page must be a positive integer")
    .toInt(),
  query("limit")
    .optional()
    .isIn(ALLOWED_LIMITS.map(String))
    .withMessage("limit must be one of 10, 20, or 50")
    .toInt(),
];
