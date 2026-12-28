import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { readFileSync } from "node:fs";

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
    expect(existsSync(new URL("../.github/dependabot.yml", root))).toBe(true);
    expect(existsSync(new URL("../SECURITY.md", root))).toBe(true);
    expect(existsSync(new URL("../CONTRIBUTING.md", root))).toBe(true);
    expect(existsSync(new URL("../CODE_OF_CONDUCT.md", root))).toBe(true);
    expect(existsSync(new URL("../docs/ARCHITECTURE.md", root))).toBe(true);
    expect(existsSync(new URL("../scripts/release-notes.mjs", root))).toBe(true);
  });

  test("package exports resolve to shipped files and include tui, rpc and gui", () => {
    const pkg = JSON.parse(read("package.json")) as {
      exports: Record<string, string>;
      files: string[];
      scripts: Record<string, string>;
    };
    for (const [key, target] of Object.entries(pkg.exports)) {
      expect(() => read(target)).not.toThrow();
      expect(key).toMatch(/^\./);
    }
    expect(pkg.exports["./rpc"]).toBe("./src/rpc.ts");
    expect(pkg.exports["./tui"]).toBe("./src/tui.ts");
    expect(pkg.exports["./gui-experimental"]).toBe("./gui/plugin.toml");
    expect(pkg.files).toContain("gui");
    expect(pkg.scripts["typecheck:gui"]).toBe("tsc --noEmit -p gui");
  });
});