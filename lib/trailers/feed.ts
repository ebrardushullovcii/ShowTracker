import type { NormalizedShow } from "../api/types";
import { trailerTitleKey, type TrailerCandidate, type TrailerFeedItem } from "./types";

/**
 * Where the feed's candidate titles come from.
 *
 * The feed only asks for "the next batch of titles, best first" and does
 * everything else itself: it drops repeats and watched titles, finds each
 * title's trailer, and drops titles that have none. What "best" means for this
 * viewer is decided in `personal.ts`.
 */
export type TrailerCandidateSource = {
  /** `page` starts at 1. Return `hasMore: false` on the last page. */
  loadPage(page: number): Promise<{ items: TrailerCandidate[]; hasMore: boolean }>;
};

/** Finds a title's trailers. Resolves to null when it has no usable video. */
export type TrailerResolver = (show: NormalizedShow) => Promise<TrailerFeedItem | null>;

export type TrailerFeedOptions = {
  source: TrailerCandidateSource;
  resolve: TrailerResolver;
  /** Titles that never enter the feed (already watched). */
  exclude?: ReadonlySet<string>;
  /** Titles shown recently. They wait until everything new has been offered. */
  recentlySeen?: ReadonlySet<string>;
  /** How many trailers are looked up at once. */
  concurrency?: number;
  onChange?: () => void;
};

export type TrailerFeedSnapshot = {
  items: TrailerFeedItem[];
  /** Nothing further can be added: every source page and held-back title was used. */
  exhausted: boolean;
  /** The last attempt to load candidates failed. `ensure` retries it. */
  failed: boolean;
};

/** Trailers that must be there whatever turns out to be unplayable. */
const MIN_READY = 3;

/**
 * Builds the feed a page at a time. Only titles with a resolved trailer are
 * ever appended, in candidate order, so the viewer can never swipe onto a
 * title that turns out to have nothing to play.
 */
export class TrailerFeed {
  private readonly source: TrailerCandidateSource;
  private readonly resolve: TrailerResolver;
  private readonly exclude: ReadonlySet<string>;
  private readonly recentlySeen: ReadonlySet<string>;
  private readonly concurrency: number;
  private readonly onChange?: () => void;

  private items: TrailerFeedItem[] = [];
  private queue: TrailerCandidate[] = [];
  private heldBack: TrailerCandidate[] = [];
  private readonly known = new Set<string>();
  private nextPage = 1;
  private sourceDone = false;
  private exhausted = false;
  private failed = false;
  private target = 0;
  private running: Promise<void> | null = null;
  private disposed = false;

  constructor(options: TrailerFeedOptions) {
    this.source = options.source;
    this.resolve = options.resolve;
    this.exclude = options.exclude ?? new Set();
    this.recentlySeen = options.recentlySeen ?? new Set();
    this.concurrency = Math.max(1, options.concurrency ?? 4);
    this.onChange = options.onChange;
  }

  snapshot(): TrailerFeedSnapshot {
    return { items: this.items, exhausted: this.exhausted, failed: this.failed };
  }

  dispose() {
    this.disposed = true;
  }

  /**
   * Takes a title back out. Whether a video may be embedded is only certain
   * once the player has loaded it, which happens a page ahead of the viewer.
   */
  remove(key: string) {
    const kept = this.items.filter((item) => item.key !== key);
    if (kept.length === this.items.length) return;
    this.items = kept;
    // One fewer is ready now. That is only worth more lookups when few are left;
    // otherwise the next swipe asks for what it needs.
    this.target = Math.max(kept.length, MIN_READY);
    this.emit();
    if (!this.exhausted && kept.length < MIN_READY) void this.ensure(MIN_READY);
  }

  /** Keeps resolving until the feed holds `count` trailers or runs out. */
  ensure(count: number): Promise<void> {
    this.target = Math.max(this.target, count);
    if (!this.running) {
      const run: Promise<void> = this.fill().then(() => {
        this.running = null;
        // A larger request can arrive just as the loop is leaving.
        const short = this.items.length < this.target;
        if (short && !this.disposed && !this.exhausted && !this.failed) return this.ensure(this.target);
      });
      this.running = run;
    }
    return this.running;
  }

  private emit() {
    if (!this.disposed) this.onChange?.();
  }

  private accept(candidates: readonly TrailerCandidate[]) {
    for (const candidate of candidates) {
      const key = trailerTitleKey(candidate.show);
      if (!key || this.known.has(key)) continue;
      this.known.add(key);
      // Titles already started stay out, unless a new season is the news.
      if (this.exclude.has(key) && !candidate.ready?.returning) continue;
      (this.recentlySeen.has(key) ? this.heldBack : this.queue).push(candidate);
    }
  }

  private async fill() {
    if (this.failed) {
      // Trying again: say so straight away instead of leaving the error up.
      this.failed = false;
      this.emit();
    }
    // Lookups overlap, but trailers join in the order their titles were ranked.
    const lookups: Promise<TrailerFeedItem | null>[] = [];
    let loading: Promise<void> | null = null;
    let broken = false;
    const short = () => this.items.length + lookups.length < this.target;
    while (!this.disposed && this.items.length < this.target) {
      while (this.queue.length && lookups.length < this.concurrency && short()) {
        lookups.push(this.lookUp(this.queue.shift()!));
      }
      if (!this.queue.length && short() && !loading && !broken) {
        if (!this.sourceDone) {
          // Trailers already being looked up do not wait for the next titles.
          loading = this.loadTitles()
            .catch(() => {
              broken = true;
            })
            .finally(() => {
              loading = null;
            });
        } else if (this.heldBack.length) {
          this.queue = this.heldBack;
          this.heldBack = [];
          continue;
        }
      }
      if (lookups.length) {
        const item = await lookups.shift()!;
        if (this.disposed) return;
        if (item?.videos.length) {
          this.items = [...this.items, item];
          this.emit();
        }
      } else if (loading) {
        await loading;
      } else if (!this.queue.length) {
        if (broken) this.failed = true;
        else this.exhausted = true;
        break;
      }
    }
    this.emit();
  }

  private async lookUp({ show, reason, ready }: TrailerCandidate) {
    if (ready) return ready;
    const item = await this.resolve(show).catch(() => null);
    return item && reason ? { ...item, reason } : item;
  }

  private async loadTitles() {
    const page = await this.source.loadPage(this.nextPage);
    this.nextPage += 1;
    this.sourceDone = !page.hasMore;
    this.accept(page.items);
  }
}
