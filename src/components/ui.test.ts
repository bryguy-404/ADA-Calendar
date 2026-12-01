import { afterEach, describe, expect, it, vi } from "vitest";
import { dateLabel, timeLabel } from "./ui";

afterEach(() => vi.unstubAllEnvs());

describe.each(["UTC", "America/Indiana/Indianapolis", "Pacific/Auckland", "Pacific/Kiritimati"])("date labels in %s", timeZone => {
  it("preserves calendar dates at day, month, year and leap-day boundaries", () => {
    vi.stubEnv("TZ", timeZone);
    expect(dateLabel("2026-11-30")).toBe("Nov 30");
    expect(dateLabel("2026-11-30", { month: "long", year: "numeric" })).toBe("November 2026");
    expect(dateLabel("2026-12-31", { weekday: "long", month: "long", day: "numeric", year: "numeric" })).toBe("Thursday, December 31, 2026");
    expect(dateLabel("2028-02-29")).toBe("Feb 29");
  });

  it("still formats actual session times in the workspace time zone", () => {
    vi.stubEnv("TZ", timeZone);
    expect(timeLabel("2026-12-09T15:00:00Z", "America/Indiana/Indianapolis")).toBe("10:00 AM");
  });
});
