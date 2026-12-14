import { createSignal, getOwner, onCleanup, type Accessor } from "solid-js";
import {
  createUsageClient,
  usageEndpoints,
  type UsageClient,
  type UsageSnapshot,
  type UsageSnapshotQuery,
} from "../../chat/index.js";
import { usePelenApi } from "../api/pelen-api.js";

const DAY_MS = 86_400_000;

/** Preset time range supported by {@link createUsageCost} and {@link UsageCostPanel}. */
export type UsageCostRange = "24h" | "7d" | "30d" | "all";

/** Options for {@link createUsageCost}. */
export interface CreateUsageCostOptions {
  /**
   * Explicit {@link UsageClient} transport (for example `createUsageClient()` or `trpcUsageClient()`).
   * Takes precedence over `endpoint`, `apiBase` and the Pelen API Context.
   *
   * @default undefined — creates a Fetch-based client from `endpoint`, `apiBase` or the Pelen API Context.
   */
  client?: UsageClient;
  /**
   * Explicit Usage Snapshot endpoint URL. Used when `client` is omitted and takes precedence over `apiBase`.
   *
   * @default undefined — derives the URL via `usageEndpoints(apiBase).usage`.
   */
  endpoint?: string;
  /**
   * API Base whose usage endpoint (`usageEndpoints(apiBase).usage`) is queried when `client` and `endpoint` are omitted.
   *
   * @default undefined — uses the nearest {@link PelenApiProvider} or `"/api"`.
   */
  apiBase?: string;
  /**
   * Initial preset time range.
   *
   * @default "7d"
   */
  initialRange?: UsageCostRange;
}

/** Reactive Usage Cost Panel controller returned by {@link createUsageCost}. */
export interface UsageCostController {
  /** Latest loaded {@link UsageSnapshot} for the active range, or `undefined` when none is loaded. */
  snapshot: Accessor<UsageSnapshot | undefined>;
  /** Currently selected preset time range. */
  range: Accessor<UsageCostRange>;
  /** `true` while loading a range that does not yet have a snapshot. */
  loading: Accessor<boolean>;
  /** `true` while refreshing a range that already has a loaded snapshot. */
  refreshing: Accessor<boolean>;
  /** Latest request error, or `undefined` when the last request succeeded. */
  error: Accessor<Error | undefined>;
  /** Switches to `range`, clears any snapshot from the previous range and starts loading. */
  setRange(range: UsageCostRange): void;
  /** Fetches a fresh {@link UsageSnapshot} for the active time range. */
  refresh(): Promise<void>;
}

function buildRangeQuery(range: UsageCostRange): UsageSnapshotQuery {
  const now = Date.now();
  switch (range) {
    case "24h":
      return { since: now - DAY_MS };
    case "7d":
      return { since: now - 7 * DAY_MS };
    case "30d":
      return { since: now - 30 * DAY_MS };
    case "all":
      return {};
  }
}

function toError(err: unknown): Error {
  if (err instanceof Error) {
    return err;
  }
  return new Error(
    typeof err === "string" && err.length > 0 ? err : "Failed to load usage snapshot",
  );
}

/**
 * Creates a reactive SolidJS controller for fetching and refreshing {@link UsageSnapshot} reports.
 *
 * Target precedence is `options.client` > `options.endpoint` > `options.apiBase` > the nearest
 * {@link PelenApiProvider} (Pelen API Context) > default `usageEndpoints()` (`"/api/ai/usage"`).
 * Preset ranges compute `since` at request time and never send `until`; `"all"` sends `{}`.
 * Superseded requests are aborted via `AbortController`, stale responses are ignored, same-range
 * refreshes preserve the previous snapshot on error and in-flight requests abort on Solid owner
 * disposal.
 *
 * @param options - {@link CreateUsageCostOptions}; omit to use the Pelen API Context or `"/api"`.
 * @returns The reactive {@link UsageCostController}.
 * @remarks Does not issue a network request until `refresh()` or `setRange()` is called. Throws a
 *   `TypeError` at creation when `client` and `endpoint` are omitted and the resolved API Base
 *   contains `?` or `#`.
 * @example
 * ```ts
 * import { createUsageCost } from "@pelen/kit/ui";
 *
 * const usage = createUsageCost({ apiBase: "/api", initialRange: "24h" });
 * void usage.refresh();
 * ```
 */
export function createUsageCost(options: CreateUsageCostOptions = {}): UsageCostController {
  const context = usePelenApi();

  if (options.client === undefined && options.endpoint === undefined) {
    usageEndpoints(options.apiBase ?? context?.apiBase);
  }

  const resolveClient = (): UsageClient => {
    if (options.client !== undefined) {
      return options.client;
    }
    if (options.endpoint !== undefined) {
      return createUsageClient({ endpoint: options.endpoint });
    }
    return createUsageClient({ apiBase: options.apiBase ?? context?.apiBase });
  };

  const [snapshot, setSnapshot] = createSignal<UsageSnapshot | undefined>(undefined);
  const [range, setRangeSignal] = createSignal<UsageCostRange>(options.initialRange ?? "7d");
  const [loading, setLoading] = createSignal(false);
  const [refreshing, setRefreshing] = createSignal(false);
  const [error, setError] = createSignal<Error | undefined>(undefined);

  let disposed = false;
  let requestSeq = 0;
  let activeAbort: AbortController | undefined;

  if (getOwner()) {
    onCleanup(() => {
      disposed = true;
      requestSeq += 1;
      const current = activeAbort;
      activeAbort = undefined;
      current?.abort();
    });
  }

  const load = async (targetRange: UsageCostRange, clearSnapshot: boolean): Promise<void> => {
    if (disposed) {
      return;
    }
    const mySeq = ++requestSeq;
    const previousAbort = activeAbort;
    const nextAbort = new AbortController();
    activeAbort = nextAbort;
    previousAbort?.abort();

    if (clearSnapshot) {
      setSnapshot(undefined);
    }

    const hasExisting = !clearSnapshot && snapshot() !== undefined;
    setError(undefined);
    setLoading(!hasExisting);
    setRefreshing(hasExisting);

    const query = buildRangeQuery(targetRange);

    try {
      const data = await resolveClient().get(query, { signal: nextAbort.signal });
      if (disposed || mySeq !== requestSeq) {
        return;
      }
      setSnapshot(data);
      setError(undefined);
    } catch (err) {
      if (disposed || mySeq !== requestSeq) {
        return;
      }
      setError(toError(err));
    } finally {
      if (!disposed && mySeq === requestSeq) {
        if (activeAbort === nextAbort) {
          activeAbort = undefined;
        }
        setLoading(false);
        setRefreshing(false);
      }
    }
  };

  const setRange = (nextRange: UsageCostRange): void => {
    if (disposed) {
      return;
    }
    const changed = nextRange !== range();
    setRangeSignal(nextRange);
    void load(nextRange, changed);
  };

  const refresh = async (): Promise<void> => {
    await load(range(), false);
  };

  return {
    snapshot,
    range,
    loading,
    refreshing,
    error,
    setRange,
    refresh,
  };
}
