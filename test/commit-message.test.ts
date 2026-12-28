import { describe, expect, test } from "bun:test";
import { validateSubject } from "../scripts/check-commit.mjs";

describe("validateSubject", () => {
  test("accepts conventional, human-readable subjects", () => {
    expect(validateSubject("feat: add a schedule window rule")).toBeNull();
    expect(validateSubject("fix(engine): re-arm the boundary timer")).toBeNull();
    expect(validateSubject("feat!: drop the legacy schedule format")).toBeNull();
    expect(validateSubject("chore(main): release 1.0.0")).toBeNull();
  });

  test("passes generated merge and revert subjects through", () => {
    expect(validateSubject("Merge pull request #1 from mucklorna/dev")).toBeNull();
    expect(validateSubject('Revert "feat: add a schedule window rule"')).toBeNull();
  });

  test("passes dependabot subjects through regardless of length", () => {
    expect(
      validateSubject("build(deps-dev): bump the development-dependencies group across 1 directory with 2 updates"),
    ).toBeNull();
    expect(validateSubject("build(deps): bump @opencode/plugin from 2.6.7 to 2.7.0")).toBeNull();
  });

  test("rejects missing type prefixes and empty subjects", () => {
    expect(validateSubject("updated the schedule")).toContain("type prefix");
    expect(validateSubject("")).toContain("empty");
    expect(validateSubject("   ")).toContain("empty");
  });

  test("rejects overlong subjects and trailing periods", () => {
    const long = `feat: ${"x".repeat(80)}`;
    expect(validateSubject(long)).toContain("72");
    expect(validateSubject("feat: add the window.")).toContain("period");
  });
});