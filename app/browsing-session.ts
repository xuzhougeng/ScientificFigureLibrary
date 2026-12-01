import type { Candidate, SearchResult } from "./search-result.ts";

/** A client may go back through pages and select across pages, but neither
 * page history nor selections are valid in a different result set. */
export class BrowsingSession {
  #current?: SearchResult;
  #pages = new Map<number, SearchResult>();
  #selection = new Map<string, Candidate>();
  readonly #selectionLimit: number;

  constructor(selectionLimit = Infinity) {
    this.#selectionLimit = selectionLimit;
  }

  get current() { return this.#current; }
  get previousPage() { return this.#current && this.#pages.get(this.#current.pagination.pageIndex - 1); }
  get selection(): ReadonlyMap<string, Candidate> { return this.#selection; }
  clearSelection() { this.#selection.clear(); }

  /** Private thumbnail hydration may replace the page object without navigating. */
  isShowing(page: SearchResult) {
    return this.#current?.resultSetId === page.resultSetId &&
      this.#current.pagination.pageIndex === page.pagination.pageIndex;
  }

  show(page: SearchResult) {
    if (this.#current?.resultSetId !== page.resultSetId) {
      this.#pages.clear();
      this.#selection.clear();
    }
    this.#current = page;
    this.#pages.set(page.pagination.pageIndex, page);
  }

  /** Local clients cap the selection itself; the MCP App caps handoff only. */
  setSelected(candidate: Candidate, checked: boolean) {
    if (!this.#current?.candidates.includes(candidate)) return "stale";
    if (checked) {
      if (!this.#selection.has(candidate.candidateId) && this.#selection.size >= this.#selectionLimit) return "limit";
      this.#selection.set(candidate.candidateId, candidate);
    } else {
      this.#selection.delete(candidate.candidateId);
    }
    return "applied";
  }
}
