# Security Policy

## Reporting a vulnerability

Please report suspected vulnerabilities privately at
<https://github.com/mucklorna/opencode-model-schedule/security/advisories/new>.
Do not open a public issue for anything that looks exploitable.

## Threat model

`opencode-model-schedule` changes the default OpenCode model from a schedule
file it reads from disk and from public holiday data it downloads from
[Nager.Date](https://date.nager.at). It holds no credentials: the schedule
file is user-authored JSONC, and Nager.Date needs no API key.

### Boundaries

| Surface | Guarantee |
|---|---|
| Schedule file | read from the configured path (`scheduleFile`); parse failures keep the last valid schedule and never reset the user's default model |
| Holiday cache | written only under `$XDG_CACHE_HOME/opencode/holidays/` (or `~/.cache/opencode/holidays/`), atomically (temp file + rename) |
| Network | exactly one outbound host: `https://date.nager.at/api/v3/PublicHolidays/{year}/{CC}`; no other requests, no secrets sent |
| Default model | applied only through `ctx.model.transform` → `editor.default.set`; only models that still exist in the registry are applied |
| Overrides | `holidays.file` paths resolve relative to the schedule file; the watcher watches only those directories |

### What the plugin does not do

- It does not route individual requests (no `experimental.model.resolve`).
- It does not carry or forward credentials; it has none.
- Error and warning messages name countries, rules and paths — never file
  contents or model settings.

## Verifying release artifacts

Every release ships a sigstore bundle (`*.tgz.bundle`) next to the tarball and
`SHASUMS256.txt`: one file with the signature, the signing certificate, and
the Rekor transparency-log entry.

The script below always verifies the release npm currently serves (the
latest). It needs `npm`, `gh` (authenticated), `sha256sum`, and `cosign` 3.x;
to pin an older release, replace the `VERSION` derivation with a literal.
Regex dots are written as `[.]` (not `\.`) on purpose: some shells, notably
Git Bash on Windows, mangle backslashes when passing arguments to native
executables:

```sh
REPO=mucklorna/opencode-model-schedule
VERSION=$(npm view @mucklorna/opencode-model-schedule version)
PKG=mucklorna-opencode-model-schedule-$VERSION.tgz
TAG="v${VERSION//./[.]}"

gh release download "$TAG" --repo "$REPO" --pattern "$PKG" --pattern "SHASUMS256.txt" --pattern "$PKG.bundle"
grep "$PKG" SHASUMS256.txt | sha256sum -c -
cosign verify-blob \
  --bundle "$PKG.bundle" \
  --certificate-identity="https://github.com/$REPO/.github/workflows/publish.yml@refs/tags/v$VERSION" \
  --certificate-oidc-issuer=https://token.actions.githubusercontent.com \
  "$PKG"
```

A successful `cosign verify-blob` proves the tarball was built by the
`publish.yml` workflow of this repository at that tag and was not altered
afterwards.
