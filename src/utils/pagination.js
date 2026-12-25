const DEFAULT_PAGE = 1;
const DEFAULT_LIMIT = 10;
const MAX_LIMIT = 50;

function parsePaginationParams(query = {}, { defaultLimit = DEFAULT_LIMIT, maxLimit = MAX_LIMIT } = {}) {
  const rawPage = parseInt(query.page, 10);
  const page = Number.isFinite(rawPage) && rawPage >= 1 ? rawPage : DEFAULT_PAGE;

  const rawLimit = parseInt(query.limit, 10);
  const limit = Number.isFinite(rawLimit) && rawLimit >= 1
    ? Math.min(rawLimit, maxLimit)
    : defaultLimit;

  const rawOffset = parseInt(query.offset, 10);
  const useExplicitOffset = query.page === undefined && Number.isFinite(rawOffset) && rawOffset >= 0;
  const offset = useExplicitOffset ? rawOffset : (page - 1) * limit;
  const effectivePage = useExplicitOffset ? Math.floor(offset / limit) + 1 : page;

  return { page: effectivePage, limit, offset };
}

function buildPaginationMeta(total, page = DEFAULT_PAGE, limit = DEFAULT_LIMIT) {
  const safeLimit = Math.max(1, Math.min(MAX_LIMIT, parseInt(limit, 10) || DEFAULT_LIMIT));
  const safeTotal = Math.max(0, parseInt(total, 10) || 0);
  const totalPages = Math.max(1, Math.ceil(safeTotal / safeLimit));
  const safePage = Math.min(Math.max(1, parseInt(page, 10) || DEFAULT_PAGE), totalPages);

  return {
    page: safePage,
    limit: safeLimit,
    total: safeTotal,
    total_pages: totalPages,
    has_prev: safePage > 1,
    has_next: safePage < totalPages
  };
}

function paginateArray(items = [], page = DEFAULT_PAGE, limit = DEFAULT_LIMIT) {
  const list = Array.isArray(items) ? items : [];
  const pagination = buildPaginationMeta(list.length, page, limit);
  const start = (pagination.page - 1) * pagination.limit;

  return {
    items: list.slice(start, start + pagination.limit),
    pagination
  };
}

module.exports = {
  DEFAULT_PAGE,
  DEFAULT_LIMIT,
  MAX_LIMIT,
  parsePaginationParams,
  buildPaginationMeta,
  paginateArray
};
