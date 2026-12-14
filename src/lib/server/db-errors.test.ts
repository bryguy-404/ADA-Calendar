import { describe, expect, it } from "vitest";
import { isStaleWriteError } from "./db-errors";

describe("isStaleWriteError", () => {
  it("recognizes the non-retried PT409 code and the legacy 40001 code only", () => {
    expect(isStaleWriteError({ code: "PT409" })).toBe(true);
    expect(isStaleWriteError({ code: "40001" })).toBe(true);
    for (const code of ["42501", "23505", "P0001", undefined]) expect(isStaleWriteError({ code })).toBe(false);
    expect(isStaleWriteError(null)).toBe(false);
  });
});
