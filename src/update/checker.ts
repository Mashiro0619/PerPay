import { readLimitedBody } from "../infrastructure/network/limited-body.ts";
import { APP_VERSION } from "../version.ts";
import { releaseNotes, type ReleaseNotes } from "./release-notes.ts";
import { compareParsedVersions, parseReleaseVersion, type ReleaseVersion } from "../shared/release-version.ts";
export { compareReleaseVersions } from "../shared/release-version.ts";

const RELEASES_API = "https://api.github.com/repos/Mashiro0619/PerPay/releases";
const RELEASE_PAGE = "https://github.com/Mashiro0619/PerPay/releases/tag/v";
const SUCCESS_CACHE_MILLISECONDS = 5 * 60_000;
const FAILURE_CACHE_MILLISECONDS = 60_000;
const MAX_RESPONSE_BYTES = 256 * 1024;
const MAX_RELEASE_LIST_BYTES = 2 * 1024 * 1024;
const RELEASE_PAGE_SIZE = 100;
const MAX_RELEASE_PAGES = 5;

export type OfficialUpdateChannel = "stable" | "prerelease";

export interface OfficialUpdate extends ReleaseNotes {
  readonly status: "update_available" | "up_to_date" | "ahead";
  readonly current_version: string;
  readonly latest_version: string;
  readonly release_url: string;
  readonly published_at: string;
  readonly checked_at: string;
}

export interface OfficialUpdateDisabled {
  readonly status: "disabled";
  readonly current_version: string;
  readonly checked_at: string;
  readonly reason: string;
}

export type OfficialUpdateResult = OfficialUpdate | OfficialUpdateDisabled;

interface PublishedRelease {
  readonly version: string;
  readonly parsed: ReleaseVersion;
  readonly url: string;
  readonly publishedAt: number;
  readonly body: unknown;
  readonly name: unknown;
}

type UpdateFailureReason = "unavailable" | "rate_limited" | "timeout" | "network" | "invalid_response";

const failureMessages: Record<UpdateFailureReason, string> = {
  unavailable: "暂时无法检查官方更新，请稍后重试。此检查不影响收款。",
  rate_limited: "官方更新源暂时限制了请求频率，请等待后重试。此检查不影响收款。",
  timeout: "连接官方更新源超时，请稍后重试。此检查不影响收款。",
  network: "暂时无法连接官方更新源，请稍后重试。此检查不影响收款。",
  invalid_response: "官方版本信息暂时无法验证，请稍后重试。此检查不影响收款。",
};

export class UpdateCheckUnavailable extends Error {
  readonly retryAfterSeconds: number;
  readonly reason: UpdateFailureReason;

  constructor(retryAfterSeconds: number, reason: UpdateFailureReason = "unavailable") {
    super(failureMessages[reason]);
    this.name = "UpdateCheckUnavailable";
    this.retryAfterSeconds = retryAfterSeconds;
    this.reason = reason;
  }
}

function publishedRelease(raw: unknown, includePrereleases: boolean): PublishedRelease | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const { draft, tag_name, prerelease, published_at, html_url, name, body } = raw as Record<string, unknown>;
  if (draft !== false || (!includePrereleases && prerelease) ||
      typeof tag_name !== "string" || !tag_name.startsWith("v") || typeof published_at !== "string") return null;
  const version = tag_name.slice(1);
  const parsed = parseReleaseVersion(version);
  const publishedAt = Date.parse(published_at);
  if (!parsed || prerelease !== (parsed.prerelease.length > 0) ||
      html_url !== RELEASE_PAGE + version || !Number.isFinite(publishedAt)) return null;
  return { version, parsed, url: html_url, publishedAt, name, body };
}

interface UpdateChannelState {
  pending: Promise<OfficialUpdate> | null;
  cache?: { checkedAt: number; expiresAt: number; value: OfficialUpdate | UpdateFailureReason };
}

interface ReleaseLookup {
  readonly channel: OfficialUpdateChannel;
  readonly signal: AbortSignal;
  bypassCooldown: boolean;
}


/** Only public release metadata is fetched; never send instance data or credentials. */
export class OfficialUpdateChecker {
  readonly #fetch: typeof fetch;
  readonly #clock: () => number;
  readonly #timeoutMilliseconds: number;
  readonly #currentVersion: string;
  readonly #current: ReleaseVersion | null;
  readonly #channels: Record<OfficialUpdateChannel, UpdateChannelState> = {
    stable: { pending: null },
    prerelease: { pending: null },
  };
  #quota = { retryAt: 0 };

  constructor(options: { fetch?: typeof fetch; clock?: () => number; timeoutMilliseconds?: number; currentVersion?: string } = {}) {
    this.#fetch = options.fetch ?? fetch;
    this.#clock = options.clock ?? Date.now;
    this.#timeoutMilliseconds = options.timeoutMilliseconds ?? 8_000;
    this.#currentVersion = options.currentVersion ?? APP_VERSION;
    this.#current = parseReleaseVersion(this.#currentVersion);
  }

  async check(channel: OfficialUpdateChannel = "prerelease", options: { refresh?: boolean } = {}): Promise<OfficialUpdate> {
    if (channel !== "stable" && channel !== "prerelease") throw new RangeError("Invalid update channel");
    if (options.refresh !== undefined && typeof options.refresh !== "boolean") throw new RangeError("Invalid update refresh option");
    // A manual request can share an in-flight real check, and is never locked out by prior cache or failure backoff.
    const state = this.#channels[channel];
    if (state.pending) return state.pending;
    const manual = options.refresh === true;
    if (!manual) {
      const now = this.#clock();
      const { cache } = state;
      const fresh = cache && now >= cache.checkedAt && now < cache.expiresAt ? cache : undefined;
      const value = fresh?.value;
      if (typeof value === "object") return value;
      this.#requireGitHubAvailable(now);
      if (fresh) throw new UpdateCheckUnavailable(Math.ceil((fresh.expiresAt - now) / 1_000), value);
    }
    state.pending = this.#load(channel, manual).finally(() => { state.pending = null; });
    return state.pending;
  }

  #requireGitHubAvailable(now = this.#clock()): void {
    if (now < this.#quota.retryAt) {
      throw new UpdateCheckUnavailable(Math.ceil((this.#quota.retryAt - now) / 1_000), "rate_limited");
    }
  }

  async #request(lookup: ReleaseLookup, page?: number): Promise<Response | null> {
    // Only construct repository URLs locally. A Link header can never choose our next target.
    const url = page === undefined
      ? RELEASES_API + "/latest"
      : RELEASES_API + "?per_page=" + RELEASE_PAGE_SIZE + "&page=" + page;
    const { signal } = lookup;
    if (!lookup.bypassCooldown) this.#requireGitHubAvailable();
    signal.throwIfAborted();
    let response: Response;
    try {
      response = await this.#fetch(url, {
        method: "GET",
        headers: {
          accept: "application/vnd.github+json",
          "user-agent": "PerPay-update-check",
          "x-github-api-version": "2022-11-28",
        },
        redirect: "error",
        credentials: "omit",
        cache: "no-store",
        signal,
      });
    } catch {
      throw new UpdateCheckUnavailable(FAILURE_CACHE_MILLISECONDS / 1_000, signal.aborted ? "timeout" : "network");
    }
    const now = this.#clock();
    const { status, headers } = response;
    const retryAt = retryAfterDeadline(headers.get("retry-after"), now);
    const exhausted = headers.get("x-ratelimit-remaining")?.trim() === "0";
    const resetAt = exhausted ? rateLimitResetDeadline(headers.get("x-ratelimit-reset"), now) : null;
    const rateLimited = status === 429 || (status === 403 && (exhausted || retryAt !== null));
    const retryDeadline = Math.max(now + FAILURE_CACHE_MILLISECONDS, retryAt ?? 0);
    if (rateLimited || resetAt !== null) {
      // A manual retry cannot ignore a quota exhausted by its own first page.
      lookup.bypassCooldown = false;
      this.#quota = { retryAt: Math.max(this.#quota.retryAt, retryDeadline, resetAt ?? 0) };
    }
    if (status === 200 && headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase() === "application/json") {
      return response;
    }
    await response.body?.cancel();
    if (rateLimited) throw new UpdateCheckUnavailable(Math.ceil((this.#quota.retryAt - now) / 1_000), "rate_limited");
    if (status === 404 && page === undefined && lookup.channel === "prerelease") return null;
    if (status === 200) throw new UpdateCheckUnavailable(FAILURE_CACHE_MILLISECONDS / 1_000, "invalid_response");
    throw new UpdateCheckUnavailable(Math.ceil((retryDeadline - now) / 1_000));
  }

  async #latest(lookup: ReleaseLookup): Promise<PublishedRelease | null> {
    const { signal } = lookup;
    // Before the first stable release GitHub returns 404, but previews can still update.
    const stableResponse = await this.#request(lookup);
    let latest: PublishedRelease | null = null;
    if (stableResponse) {
      latest = publishedRelease(await readRelease(stableResponse, signal), false);
      if (!latest) throw new Error("Invalid official stable release metadata");
    }
    if (lookup.channel === "stable") return latest;
    for (let page = 1; page <= MAX_RELEASE_PAGES; page += 1) {
      const response = await this.#request(lookup, page);
      if (!response) throw new Error("Official release list is unavailable");
      const releases = await readRelease(response, signal, MAX_RELEASE_LIST_BYTES);
      if (!Array.isArray(releases) || releases.length > RELEASE_PAGE_SIZE) throw new Error("Invalid official release list");
      for (const raw of releases) {
        const release = publishedRelease(raw, true);
        // Drafts and noncanonical/mislabeled releases are never update candidates.
        if (release && (!latest || compareParsedVersions(release.parsed, latest.parsed) > 0)) latest = release;
      }
      const hasNext = /;\s*rel="next"/i.test(response.headers.get("link") ?? "");
      if (releases.length < RELEASE_PAGE_SIZE && !hasNext) return latest;
    }
    // A truncated list cannot establish "latest", even if the current page has an update.
    throw new Error("Official release list exceeds the bounded lookup");
  }

  async #load(channel: OfficialUpdateChannel, manual: boolean): Promise<OfficialUpdate> {
    const quota = this.#quota;
    let lookup: ReleaseLookup | undefined;
    try {
      if (!this.#current) throw new Error("Invalid current version");
      lookup = { channel, signal: AbortSignal.timeout(this.#timeoutMilliseconds), bypassCooldown: manual };
      const release = await this.#latest(lookup);
      if (!release) throw new Error("No official release is available");
      const comparison = compareParsedVersions(this.#current, release.parsed);
      lookup.signal.throwIfAborted();
      const checkedAt = this.#clock();
      const result: OfficialUpdate = Object.freeze({
        status: comparison < 0 ? "update_available" : comparison === 0 ? "up_to_date" : "ahead",
        current_version: this.#currentVersion,
        latest_version: release.version,
        release_url: release.url,
        ...(comparison < 0 ? releaseNotes(release.body, release.name) : {}),
        published_at: new Date(release.publishedAt).toISOString(),
        checked_at: new Date(checkedAt).toISOString(),
      });
      // A later limit on either channel replaces the quota even if the deadline is unchanged.
      if (manual && this.#quota === quota) {
        quota.retryAt = 0;
        for (const state of Object.values(this.#channels)) {
          if (state.cache?.value === "rate_limited") delete state.cache;
        }
      }
      this.#channels[channel].cache = { checkedAt, expiresAt: checkedAt + SUCCESS_CACHE_MILLISECONDS, value: result };
      return result;
    } catch (error) {
      const checkedAt = this.#clock();
      const reason = lookup?.signal.aborted ? "timeout" : error instanceof UpdateCheckUnavailable ? error.reason : "invalid_response";
      const retryAfter = error instanceof UpdateCheckUnavailable ? error.retryAfterSeconds * 1_000 : FAILURE_CACHE_MILLISECONDS;
      const expiresAt = Math.max(
        checkedAt + FAILURE_CACHE_MILLISECONDS,
        checkedAt + retryAfter,
        (lookup?.bypassCooldown ?? manual) ? 0 : this.#quota.retryAt,
      );
      // A failed refresh replaces old success; callers must never infer "up to date" from it.
      this.#channels[channel].cache = { checkedAt, expiresAt, value: reason };
      throw new UpdateCheckUnavailable(Math.max(1, Math.ceil((expiresAt - checkedAt) / 1_000)), reason);
    }
  }
}

const day = "(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)";
const month = "(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)";
const time = "[0-2][0-9]:[0-5][0-9]:[0-5][0-9]";
const httpDatePattern = new RegExp("^(?:" +
  day + ", [0-3][0-9] " + month + " [0-9]{4} " + time + " GMT|" +
  "(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday), [0-3][0-9]-" + month + "-[0-9]{2} " + time + " GMT|" +
  day + " " + month + " (?: [1-9]|[0-3][0-9]) " + time + " [0-9]{4})$");

function retryAfterDeadline(value: string | null, now: number): number | null {
  if (value === null) return null;
  const raw = value.trim();
  if (/^\d+$/.test(raw)) {
    const milliseconds = Number(raw) * 1_000;
    return Number.isSafeInteger(milliseconds) && Number.isSafeInteger(now + milliseconds) ? now + milliseconds : null;
  }
  if (!httpDatePattern.test(raw)) return null;
  const deadline = Date.parse(raw.endsWith(" GMT") ? raw : raw + " GMT");
  return Number.isFinite(deadline) ? Math.max(now, deadline) : null;
}

function rateLimitResetDeadline(value: string | null, now: number): number | null {
  if (value === null || !/^\d+$/.test(value.trim())) return null;
  const deadline = Number(value.trim()) * 1_000;
  return Number.isSafeInteger(deadline) && deadline > now ? deadline : null;
}

async function readRelease(response: Response, signal: AbortSignal, maximumBytes = MAX_RESPONSE_BYTES): Promise<unknown> {
  const length = response.headers.get("content-length");
  if (length !== null && (!/^\d+$/.test(length) || Number(length) > maximumBytes)) {
    await response.body?.cancel();
    throw new Error("Official release response is too large");
  }
  if (!response.body) throw new Error("Empty official release response");
  const bytes = await readLimitedBody(response.body, maximumBytes, { signal });
  if (!bytes) throw new Error("Official release response is too large");
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
}
