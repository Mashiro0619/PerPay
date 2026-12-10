import { describe, expect, it } from "vitest";
import { isAuditActivityIncluded, readAuditFilters } from "../src/api/audit";

describe("unified audit filter parsing", () => {
  it("defaults to core audit events without routine HTTP polling noise", () => {
    const params = new URLSearchParams();
    expect(isAuditActivityIncluded(params)).toBe(false);
    expect(readAuditFilters(params)).toEqual({ source: "core" });
  });

  it("merges core and deduplicated activity when include_activity=1 is enabled", () => {
    const params = new URLSearchParams({ include_activity: "1", actor_type: "ADMIN" });
    expect(isAuditActivityIncluded(params)).toBe(true);
    expect(readAuditFilters(params)).toEqual({ actor_type: "ADMIN", deduplicate_http: true });
  });

  it("queries full HTTP requests without deduplication when filtering explicitly by requests category", () => {
    const params = new URLSearchParams({ include_activity: "1", category: "requests" });
    expect(isAuditActivityIncluded(params)).toBe(true);
    expect(readAuditFilters(params)).toEqual({ source: "activity", category: "requests" });
  });

  it("auto-enables activity view for activity-only categories and legacy source=activity bookmarks", () => {
    const bgParams = new URLSearchParams({ category: "background" });
    expect(isAuditActivityIncluded(bgParams)).toBe(true);
    expect(readAuditFilters(bgParams)).toEqual({ category: "background", deduplicate_http: true });

    const legacyActivity = new URLSearchParams({ source: "activity" });
    expect(isAuditActivityIncluded(legacyActivity)).toBe(true);
    expect(readAuditFilters(legacyActivity)).toEqual({ source: "activity" });
  });

  it("canonicalizes multi-site site_id filters including unassociated events", () => {
    const params = new URLSearchParams({ site_id: "site_b, unassociated, site_a, site_b, ALL" });
    expect(readAuditFilters(params)).toEqual({
      source: "core",
      site_id: "site_a,site_b,unassociated",
    });

    const emptySite = new URLSearchParams({ site_id: "ALL, ," });
    expect(readAuditFilters(emptySite)).toEqual({ source: "core" });
  });
});
