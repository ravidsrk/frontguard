# Security Policy

## Reporting a Vulnerability

Please report security vulnerabilities by emailing security@frontguard.dev.

Do NOT open a public GitHub issue for security vulnerabilities.

## Supported Versions

| Package | Version | Supported |
|---------|---------|-----------|
| `@frontguard/cli` | `0.2.x` | ✅ |
| `@frontguard/playwright` | `0.2.x` | ✅ |
| `@frontguard/mcp` | `0.2.x` | ✅ |
| `create-frontguard-plugin` | `0.2.x` | ✅ |
| `@frontguard/netlify-plugin` | `0.2.x` | ✅ |
| All packages | `< 0.2.0` | ❌ |

`0.3.x` is not published yet. It is added here when it is. Reports about the code in this repository are welcome before that.

## Scope

The following are in scope:
- The `@frontguard/cli` npm package
- The `@frontguard/playwright` npm package
- The `@frontguard/mcp` npm package
- The `create-frontguard-plugin` npm package
- The `@frontguard/netlify-plugin` npm package
- The frontguard GitHub Action
- The website frontguard.dev and the source in `packages/cloud-api`. The API itself is not deployed.

## Response Timeline

We aim to acknowledge reports within 48 hours and provide a fix within 7 days for critical issues.
