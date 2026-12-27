import type { NormalizedShow } from "../api/types";
import { trailerTitleKey, type TrailerCandidate, type TrailerFeedItem, type TrailerType } from "./types";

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
export type TrailerResolver = (
  show: NormalizedShow,
  signal?: AbortSignal,
  bucket?: TrailerType
) => Promise<TrailerFeedItem | null>;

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
/** Between two trailers that follow from a like there are this many others. */
const OTHERS_BETWEEN = 2;
/** The trailer on screen and the next one stay where they are: the next may already be playing out of sight. */
const SETTLED_AHEAD = 2;

/**
 * Builds the feed a page at a time. Only titles with a resolved trailer are
 * ever appended, in candidate order, so the viewer can never swipe onto a
 * title that turns out to have nothing to play.
 */
export class TrailerFeed {
  private readonly source: TrailerCandidateSource;
  private readonly resolve: TrailerResolver;
  private readonly exclude: ReadonlySet<string>;
  private readonly recentlySeen: Set<string>;
  private readonly concurrency: number;
  private readonly onChange?: () => void;

  private items: TrailerFeedItem[] = [];
  private queue: TrailerCandidate[] = [];
  private heldBack: TrailerCandidate[] = [];
  private readonly known = new Set<string>();
  /** Trailers that are here because of a like. */
  private readonly follows = new Set<string>();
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
    this.recentlySeen = new Set(options.recentlySeen);
    this.concurrency = Math.max(1, options.concurrency ?? 4);
    this.onChange = options.onChange;
  }

  snapshot(): TrailerFeedSnapshot {
    return { items: this.items, exhausted: this.exhausted, failed: this.failed };
  }

  knows(key: string) {
    return this.known.has(key);
  }

  /** Keep unseen pages and unresolved picks, including returning seasons.
   * Already visited trailers wait behind them, as on the next visit. */
  startWith(first: TrailerFeedItem, seen: ReadonlySet<string>) {
    // A new head expands the queue by one, but promoting a queued title
    // doesn't. Preserve the remaining work in either case so fill() can
    // still deliver every lookup it already started.
    const outstanding = Math.max(0, this.target - this.items.length);
    this.known.add(first.key);
    this.failed = false;
    for (const key of seen) this.recentlySeen.add(key);
    const rest = this.items.filter(item => item.key !== first.key);
    const earlier = rest.filter(item => seen.has(item.key));
    this.items = [first, ...rest.filter(item => !seen.has(item.key))];
    this.heldBack.push(...earlier.map(item => ({ show: item.show, ready: item })));
    if (earlier.length) this.exhausted = false;
    this.target = this.items.length + outstanding;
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

  /**
   * The viewer has watched these on another device meanwhile. The ones they
   * have not reached here wait until everything new has been offered, like any
   * they had seen before.
   */
  hold(keys: ReadonlySet<string>, reached: number) {
    keys.forEach((key) => this.recentlySeen.add(key));
    const waits = ({ show }: Pick<TrailerCandidate, "show">) => keys.has(trailerTitleKey(show) ?? "");
    this.heldBack.push(...this.queue.filter(waits));
    this.queue = this.queue.filter((candidate) => !waits(candidate));
    const from = reached + SETTLED_AHEAD;
    const held = this.items.filter((item, at) => at >= from && keys.has(item.key));
    if (!held.length) return;
    this.heldBack.push(...held.map((item) => ({ show: item.show, reason: item.reason, ready: item })));
    const before = this.items.length;
    this.items = this.items.filter((item) => !held.includes(item));
    this.emit();
    // As many as there were, with others in their place.
    this.exhausted = false;
    void this.ensure(before);
  }

  /**
   * Works titles that follow from a like in among the trailers the viewer has
   * not reached: the first of them right after the next trailer, and never more
   * than one in three, however many likes there were. Titles that are lined up
   * already move, the others are looked up first.
   */
  async weave(candidates: readonly TrailerCandidate[], reached: () => number) {
    const found = await Promise.all(
      candidates.map(async (candidate) => {
        const key = trailerTitleKey(candidate.show);
        if (!key || this.exclude.has(key)) return null;
        const lined = this.items.find((item) => item.key === key);
        if (lined) return candidate.reason ? { ...lined, reason: candidate.reason } : lined;
        this.known.add(key);
        this.queue = this.queue.filter((other) => trailerTitleKey(other.show) !== key);
        this.heldBack = this.heldBack.filter((other) => trailerTitleKey(other.show) !== key);
        return this.lookUp(candidate);
      })
    );
    if (this.disposed) return;
    const from = Math.min(this.items.length, reached() + SETTLED_AHEAD);
    const head = this.items.slice(0, from);
    const arrived = found.flatMap((item) => (item?.videos.length && !head.some(({ key }) => key === item.key) ? [item] : []));
    if (!arrived.length) return;
    const moved = new Set(arrived.map(({ key }) => key));
    moved.forEach((key) => this.follows.add(key));
    const rest = this.items.slice(from).filter(({ key }) => !moved.has(key));
    // The latest like first, then what is still waiting from the ones before.
    const follows = [...arrived, ...rest.filter(({ key }) => this.follows.has(key))];
    const others = rest.filter(({ key }) => !this.follows.has(key));
    const items = [...head];
    while (follows.length || others.length) {
      const crowded = items.slice(-OTHERS_BETWEEN).some(({ key }) => this.follows.has(key));
      const next = follows.length && !crowded ? follows.shift() : others.shift();
      if (!next) break;
      items.push(next);
    }
    // No others left to put between them. They come as the next ones do.
    this.queue = [...follows.map((item) => ({ show: item.show, reason: item.reason, ready: item })), ...this.queue];
    this.items = items;
    this.emit();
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
      if (candidate.follows) this.follows.add(key);
      (this.recentlySeen.has(key) ? this.heldBack : this.queue).push(candidate);
    }
  }

  /** The next title to look up: a follow-up to a like when one is due, and none while the last one is still close. */
  private nextUp(underWay: readonly string[]): TrailerCandidate | undefined {
    const last = [...this.items.slice(-OTHERS_BETWEEN).map(({ key }) => key), ...underWay].slice(-OTHERS_BETWEEN);
    const crowded = last.some((key) => this.follows.has(key));
    let at = this.queue.findIndex(({ show }) => this.follows.has(trailerTitleKey(show) ?? "") !== crowded);
    // Nothing else is coming to put between them.
    if (at < 0 && (!crowded || (this.sourceDone && !this.heldBack.length))) at = 0;
    return at < 0 ? undefined : this.queue.splice(at, 1)[0];
  }

  private async fill() {
    if (this.failed) {
      // Trying again: say so straight away instead of leaving the error up.
      this.failed = false;
      this.emit();
    }
    // Lookups overlap, but trailers join in the order their titles were ranked.
    const lookups: Promise<TrailerFeedItem | null>[] = [];
    const underWay: string[] = [];
    let loading: Promise<void> | null = null;
    let broken = false;
    const short = () => this.items.length + lookups.length < this.target;
    while (!this.disposed && this.items.length < this.target) {
      let next: TrailerCandidate | undefined;
      while (lookups.length < this.concurrency && short() && (next = this.nextUp(underWay))) {
        underWay.push(trailerTitleKey(next.show) ?? "");
        lookups.push(this.lookUp(next));
      }
      if (lookups.length < this.concurrency && short() && !loading && !broken) {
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
          this.queue.push(...this.heldBack);
          this.heldBack = [];
          continue;
        }
      }
      if (lookups.length) {
        const item = await lookups.shift()!;
        underWay.shift();
        if (this.disposed) return;
        if (item?.videos.length) {
          this.items = [...this.items, item];
          this.emit();
        }
      } else if (loading) {
        await loading;
      } else {
        if (broken) this.failed = true;
        else this.exhausted = true;
        break;
      }
    }
    this.emit();
  }

  private async lookUp({ show, reason, ready, mediaBucket }: TrailerCandidate) {
    if (ready) return ready;
    const item = await this.resolve(show, undefined, mediaBucket).catch(() => null);
    return item && reason ? { ...item, reason } : item;
  }

  private async loadTitles() {
    const page = await this.source.loadPage(this.nextPage);
    this.nextPage += 1;
    this.sourceDone = !page.hasMore;
    this.accept(page.items);
  }
}
