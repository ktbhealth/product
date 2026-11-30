# Security policy

## Reporting a vulnerability

Do not open a public issue for security vulnerabilities. Report them through
GitHub private security advisories:
<https://github.com/ktbhealth/product/security/advisories/new>

Please include the affected commit or deployment, reproduction steps, impact,
and whether any real patient or personal data was exposed. Do not include real
patient data, credentials, tokens, or secrets in the report; use synthetic
redacted examples only.

## Scope

KTB handles sensitive clinical documentation. Reports involving unauthorized
access, tenant isolation failures, authentication or authorization bypasses,
audit-trail tampering, encryption/key-management failures, data leakage, and
vulnerable dependencies are in scope.

Demo, test, and development accounts must use synthetic data only. Never use
real patient data in this repository, issues, tests, fixtures, screenshots, or
demo environments.

## Response expectations

We will acknowledge reports as soon as practical, investigate, and coordinate
disclosure with the reporter. Because this is currently a hackathon-stage
project, no formal SLA or bug bounty is offered.
