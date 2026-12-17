import test from "node:test";
import assert from "node:assert/strict";

import {
  DEFAULT_PAGE_SIZE,
  PAGE_SIZE_OPTIONS,
  lastPageFor,
  metaWithoutOneItem,
  parseLimit,
  parsePage,
  visibleControls,
  withPageParams,
} from "../src/lib/pagination.js";

test("page sizes match the backend's allowed limits", () => {
  assert.deepEqual(PAGE_SIZE_OPTIONS, [10, 20, 50]);
  assert.equal(DEFAULT_PAGE_SIZE, 10);
});

test("parsePage falls back to page 1 for anything that is not a positive whole number", () => {
  assert.equal(parsePage("3"), 3);
  assert.equal(parsePage(2), 2);
  for (const value of ["0", "-2", "abc", "", null, undefined, NaN]) {
    assert.equal(parsePage(value), 1, String(value));
  }
});

test("parseLimit accepts only the allowed sizes", () => {
  for (const size of PAGE_SIZE_OPTIONS) assert.equal(parseLimit(String(size)), size);
  for (const value of ["7", "100", "0", "-10", "abc", "", null, undefined]) {
    assert.equal(parseLimit(value), DEFAULT_PAGE_SIZE, String(value));
  }
});

test("lastPageFor is where a list ends, and where a new answer lands", () => {
  assert.equal(lastPageFor(0, 10), 1);
  assert.equal(lastPageFor(1, 10), 1);
  assert.equal(lastPageFor(10, 10), 1);
  assert.equal(lastPageFor(11, 10), 2);
  assert.equal(lastPageFor(23 + 1, 10), 3, "24th answer goes on page 3");
  assert.equal(lastPageFor(20 + 1, 10), 3, "the 21st answer starts a new page");
  assert.equal(lastPageFor(21, 20), 2);
  assert.equal(lastPageFor(21, 7), 3, "an unknown size counts as 10");
  assert.equal(lastPageFor(-5, 10), 1);
  assert.equal(lastPageFor("25", "10"), 3);
});

test("withPageParams keeps other parameters and leaves defaults out of the URL", () => {
  const start = new URLSearchParams("q=react&page=4&limit=20");
  assert.equal(withPageParams(start, { page: 1 }).toString(), "q=react&limit=20");
  assert.equal(withPageParams(start, { page: 3 }).toString(), "q=react&page=3&limit=20");
  assert.equal(
    withPageParams(start, { page: 1, limit: 10 }).toString(),
    "q=react",
    "page 1 and the default size are the same as no parameters",
  );
  assert.equal(
    withPageParams(start, { page: 1, limit: 50 }).toString(),
    "q=react&limit=50",
  );
  assert.equal(start.toString(), "q=react&page=4&limit=20", "the input is not changed");
});

test("withPageParams can use other names, as the answers list does", () => {
  const next = withPageParams(new URLSearchParams(""), {
    page: 2,
    limit: 20,
    pageKey: "answersPage",
    limitKey: "answersLimit",
  });
  assert.equal(next.toString(), "answersPage=2&answersLimit=20");
  assert.equal(
    withPageParams(next, {
      page: 1,
      pageKey: "answersPage",
      limitKey: "answersLimit",
    }).toString(),
    "answersLimit=20",
  );
});

test("controls are hidden when there is nothing to page", () => {
  assert.deepEqual(visibleControls({ totalItems: 0, totalPages: 0 }), {
    showPages: false,
    showLimit: false,
    visible: false,
  });
  // 7 results fit on one page, and every size would look the same.
  assert.equal(visibleControls({ totalItems: 7, totalPages: 1 }).visible, false);
  assert.equal(visibleControls({ totalItems: 10, totalPages: 1 }).visible, false);
});

test("controls appear only when they do something", () => {
  const eleven = visibleControls({ totalItems: 11, totalPages: 2 });
  assert.deepEqual(eleven, { showPages: true, showLimit: true, visible: true });

  // On size 50, 25 results are one page, but the picker is needed to go back.
  const onOnePage = visibleControls({ totalItems: 25, totalPages: 1 });
  assert.deepEqual(onOnePage, { showPages: false, showLimit: true, visible: true });

  const noPicker = visibleControls({
    totalItems: 25,
    totalPages: 3,
    canChangeLimit: false,
  });
  assert.deepEqual(noPicker, { showPages: true, showLimit: false, visible: true });
});

test("metaWithoutOneItem keeps the page information consistent", () => {
  const meta = {
    currentPage: 3,
    limit: 10,
    totalItems: 21,
    totalPages: 3,
    hasNextPage: false,
    hasPreviousPage: true,
  };
  // Removing the only answer on the last page leaves two pages.
  assert.deepEqual(metaWithoutOneItem(meta), {
    currentPage: 2,
    limit: 10,
    totalItems: 20,
    totalPages: 2,
    hasNextPage: false,
    hasPreviousPage: true,
  });
  assert.equal(
    metaWithoutOneItem({ ...meta, currentPage: 1, totalItems: 25 }).totalPages,
    3,
  );
  const single = metaWithoutOneItem({
    currentPage: 1,
    limit: 10,
    totalItems: 1,
    totalPages: 1,
    hasNextPage: false,
    hasPreviousPage: false,
  });
  assert.equal(single.totalItems, 0);
  assert.equal(single.totalPages, 0);
  assert.equal(single.currentPage, 1);
  assert.equal(metaWithoutOneItem(null), null);
});
