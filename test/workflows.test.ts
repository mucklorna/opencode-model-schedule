import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const root = new URL("../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), "utf8");

describe("CI and release configuration", () => {
  test("ci runs tests on Linux and Windows, coverage and both typechecks", () => {
    const ci = read(".github/workflows/ci.yml");
    expect(ci).toContain("ubuntu-latest");
    expect(ci).toContain("windows-latest");
    expect(ci).toContain("bun test --coverage");
    expect(ci).toContain("bun test");
    expect(ci).toContain("bun run typecheck");
    expect(ci).toContain("bun run typecheck:gui");
    expect(ci).toContain("zizmor");
    expect(ci).toContain("actionlint");
  });

  test("publish runs only for version tags, verifies versions, publishes a tarball and signs it", () => {
    const publish = read(".github/workflows/publish.yml");
    expect(publish).toContain("if: github.ref_type == 'tag' && startsWith(github.ref, 'refs/tags/v')");
    expect(publish).not.toMatch(/^\s+environment:/m);
    expect(publish).toContain("package.json");
    expect(publish).toContain("gui/plugin.toml");
    expect(publish).toContain("npm pack --pack-destination dist");
    expect(publish).toContain('npm publish "./$TARBALL" --access public');
    expect(publish).toContain("cosign sign-blob");
    expect(publish).toContain("actions/attest");
    expect(publish).toContain("gh release create");
  });

  test("release-please keeps the gui manifest version in sync", () => {
    const config = JSON.parse(read("release-please-config.json")) as {
      packages: Record<string, { "extra-files"?: Array<{ path: string; jsonpath: string }> }>;
    };
    const extra = config.packages["."]?.["extra-files"] ?? [];
    expect(extra.some((item) => item.path === "gui/plugin.toml" && item.jsonpath === "$.version")).toBe(true);
  });

  test("package, manifest and gui manifest versions match", () => {
    const pkg = JSON.parse(read("package.json")) as { version: string; name: string };
    const manifest = JSON.parse(read(".release-please-manifest.json")) as Record<string, string>;
    const toml = read("gui/plugin.toml");
    const version = /^version\s*=\s*"([^"]+)"/m.exec(toml)?.[1];
    expect(pkg.name).toBe("@mucklorna/opencode-model-schedule");
    expect(manifest["."]).toBe(pkg.version);
    expect(version).toBe(pkg.version);
    expect(toml).toContain('id = "model-schedule"');
    expect(toml).toContain('capabilities = ["server-rpc"]');
  });

  test("security and hygiene workflows are present", () => {
    const lint = read(".github/workflows/workflows-lint.yml");
    expect(lint).toContain("actionlint");
    expect(lint).toContain("zizmor");
    const codeql = read(".github/workflows/codeql.yml");
    expect(codeql).toContain("javascript-typescript");
    expect(codeql).toContain("cron:");
    const ci = read(".github/workflows/ci.yml");
    expect(ci).toContain("commit-messages");
    expect(ci).toContain("scripts/check-commit.mjs");
    for (const path of [
      ".github/dependabot.yml",
      "SECURITY.md",
      "CONTRIBUTING.md",
      "CODE_OF_CONDUCT.md",
      "docs/ARCHITECTURE.md",
      "scripts/release-notes.mjs",
      "scripts/check-commit.mjs",
      ".githooks/prepare-commit-msg",
      ".gitmessage",
    ]) {
      expect(existsSync(join(import.meta.dir, "..", path))).toBe(true);
    }
  });

  test("package exports resolve to shipped files and include tui, rpc and gui", () => {
    const pkg = JSON.parse(read("package.json")) as {
      exports: Record<string, unknown>;
      files: string[];
      scripts: Record<string, string>;
    };
    // The "." export may carry conditions (types/import); flatten to file paths.
    const flatten = (target: unknown): string | undefined =>
      typeof target === "string" ? target : target && typeof target === "object" ? Object.values(target).map(flatten).find(Boolean) : undefined;
    for (const [key, target] of Object.entries(pkg.exports)) {
      const file = flatten(target);
      expect(file).toBeDefined();
      expect(existsSync(join(import.meta.dir, "..", file ?? ""))).toBe(true);
      expect(key).toMatch(/^\./);
    }
    expect(flatten(pkg.exports["."])).toBe("./src/index.ts");
    expect(flatten(pkg.exports["./rpc"])).toBe("./src/rpc.ts");
    expect(flatten(pkg.exports["./tui"])).toBe("./src/tui.ts");
    expect(flatten(pkg.exports["./gui-experimental"])).toBe("./gui/plugin.toml");
    expect(pkg.files).toEqual(expect.arrayContaining(["src", "gui", "docs", "SECURITY.md"]));
    expect(pkg.scripts["typecheck:gui"]).toBe("tsc --noEmit -p gui");
    expect(pkg.scripts["check"]).toContain("tsc --noEmit -p gui");
  });
});