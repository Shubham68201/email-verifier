# 📧 Email Verification Module

A production-ready email verification module built with **Node.js ES Modules**. Performs deep multi-stage verification — from regex syntax checking all the way down to raw TCP SMTP handshakes — without relying on any high-level email libraries.

---

## Features

- **Syntax Validation** — RFC-compliant regex checks (no `@`, multiple `@`, double dots, bad domain format, length > 254 chars)
- **Typo Detection** — Levenshtein distance algorithm suggests corrections for common domain typos (`gmial.com` → `gmail.com`)
- **DNS MX Lookup** — Resolves and validates MX records for the email domain using `dns/promises`
- **SMTP Verification** — Low-level TCP socket handshake (`net`) performing `HELO → MAIL FROM → RCPT TO` to check mailbox existence at the protocol level
- **MX Record Caching** — In-memory cache with configurable TTL to avoid redundant DNS lookups
- **Express REST API** — Bonus `POST /verify-email` endpoint
- **Full Test Suite** — 46 Jest unit tests covering all stages and edge cases, with zero real network calls

---

## Project Structure

```
email-verifier/
├── src/
│   ├── verifyEmail.js     # Main orchestrator — runs the full verification pipeline
│   ├── smtpClient.js      # Low-level SMTP check via raw TCP socket (net module)
│   ├── didYouMean.js      # Levenshtein typo detection for common email domains
│   └── index.js           # Express API server (POST /verify-email)
├── tests/
│   └── verifyEmail.test.js  # 46 Jest unit tests (DNS + SMTP fully mocked)
├── .env                   # Environment configuration
├── package.json
└── README.md
```

---

## Getting Started

### Prerequisites

- Node.js v18+ (ES Modules + `dns/promises` support required)
- npm

### Installation

```bash
# Clone or unzip the project
cd email-verifier

# Install dependencies
npm install
```

### Running the API Server

```bash
# Production
npm start

# Development (with auto-reload via nodemon)
npm run dev
```

The server starts on `http://localhost:3000` by default.

### Running Tests

```bash
npm test
```

Expected output:

```
Tests:       46 passed, 46 total
Coverage:    ~97% statements | 100% functions
Time:        ~1s
```

---

## Configuration

All options are set via `.env`:

| Variable          | Default                 | Description                                      |
| ----------------- | ----------------------- | ------------------------------------------------ |
| `SMTP_PORT`       | `25`                    | Port used for SMTP connections                   |
| `SMTP_TIMEOUT_MS` | `10000`                 | Milliseconds before an SMTP connection times out |
| `HELO_DOMAIN`     | `verifier.local`        | Domain sent in the SMTP `HELO` command           |
| `MAIL_FROM`       | `verify@verifier.local` | Sender address used in `MAIL FROM`               |
| `PORT`            | `3000`                  | Express API server port                          |
| `CACHE_TTL_MS`    | `300000`                | MX record cache TTL in milliseconds (5 min)      |

---

## API Reference

### `POST /verify-email`

Verifies a single email address through the full pipeline.

**Request**

```http
POST /verify-email
Content-Type: application/json

{
  "email": "user@gmial.com"
}
```

**Response**

```json
{
  "email": "user@gmial.com",
  "result": "invalid",
  "resultcode": 6,
  "subresult": "typo_detected",
  "domain": "gmial.com",
  "mxRecords": [],
  "executiontime": 3,
  "error": null,
  "timestamp": "2024-01-15T10:30:00.000Z",
  "didyoumean": "user@gmail.com"
}
```

### `GET /health`

```json
{ "status": "ok", "timestamp": "2024-01-15T10:30:00.000Z" }
```

---

## Response Schema

| Field           | Type                                    | Description                                        |
| --------------- | --------------------------------------- | -------------------------------------------------- |
| `email`         | `string`                                | The input email address                            |
| `result`        | `"valid"` \| `"invalid"` \| `"unknown"` | Human-readable verification outcome                |
| `resultcode`    | `number`                                | `1` = valid, `3` = unknown, `6` = invalid          |
| `subresult`     | `string`                                | Specific reason/stage (see table below)            |
| `domain`        | `string`                                | Extracted domain from the email                    |
| `mxRecords`     | `string[]`                              | MX hostnames sorted by priority (ascending)        |
| `executiontime` | `number`                                | Total verification time in milliseconds            |
| `error`         | `string \| null`                        | Error message if a stage failed, otherwise `null`  |
| `timestamp`     | `string`                                | ISO 8601 timestamp of when verification ran        |
| `didyoumean`    | `string` _(optional)_                   | Suggested correction if a domain typo was detected |

### Subresult Values

| `subresult`              | `result` | Meaning                                       |
| ------------------------ | -------- | --------------------------------------------- |
| `smtp_ok`                | valid    | SMTP server confirmed mailbox exists (250)    |
| `invalid_syntax`         | invalid  | Failed regex / format check                   |
| `typo_detected`          | invalid  | Domain looks like a typo; `didyoumean` is set |
| `no_mx_records`          | invalid  | Domain has no MX records                      |
| `dns_domain_not_found`   | invalid  | Domain does not exist (ENOTFOUND / ENODATA)   |
| `smtp_mailbox_not_found` | invalid  | SMTP returned 5xx (mailbox does not exist)    |
| `smtp_timeout`           | unknown  | TCP connection timed out                      |
| `smtp_connection_error`  | unknown  | Could not connect to SMTP server              |
| `smtp_temp_fail`         | unknown  | SMTP returned 4xx (greylisted / temp failure) |
| `dns_lookup_error`       | unknown  | DNS query failed for a transient reason       |
| `smtp_connection_closed` | unknown  | Server closed connection before verification  |

---

## Programmatic Usage

```js
import { verifyEmail } from "./src/verifyEmail.js";

const result = await verifyEmail("user@example.com");

console.log(result);
// {
//   email: 'user@example.com',
//   result: 'valid',
//   resultcode: 1,
//   subresult: 'smtp_ok',
//   domain: 'example.com',
//   mxRecords: ['mail.example.com'],
//   executiontime: 412,
//   error: null,
//   timestamp: '2024-01-15T10:30:00.412Z'
// }
```

You can also use individual modules directly:

```js
import { validateSyntax } from "./src/verifyEmail.js";
import { getDidYouMean } from "./src/didYouMean.js";
import { checkSmtp } from "./src/smtpClient.js";

// Syntax only
validateSyntax("bad@@email.com");
// { valid: false, reason: 'Multiple @ symbols found' }

// Typo detection only
getDidYouMean("user@yaho.com");
// 'user@yahoo.com'

// SMTP only (requires a valid MX host)
await checkSmtp("user@example.com", "mail.example.com");
// { result: 'valid', subresult: 'smtp_ok', code: 250, error: null }
```

---

## Verification Pipeline

```
Input Email
    │
    ▼
┌─────────────────────┐
│   1. Syntax Check   │──── invalid ──▶ { result: "invalid", subresult: "invalid_syntax" }
└─────────────────────┘
    │ valid
    ▼
┌─────────────────────┐
│  2. Typo Detection  │──── typo ────▶ { result: "invalid", subresult: "typo_detected", didyoumean: "..." }
└─────────────────────┘
    │ no typo
    ▼
┌─────────────────────┐
│  3. DNS MX Lookup   │──── fail ────▶ { result: "invalid" | "unknown" }
└─────────────────────┘
    │ records found
    ▼
┌─────────────────────┐
│ 4. SMTP Handshake   │──── 250 ────▶ { result: "valid" }
│  (per MX host,      │──── 5xx ────▶ { result: "invalid" }
│   priority order)   │──── 4xx ────▶ { result: "unknown" }
└─────────────────────┘    timeout ──▶ { result: "unknown" }
```

---

## SMTP Handshake Detail

The `smtpClient.js` module opens a raw TCP socket to port 25 of the MX host and drives a minimal SMTP conversation:

```
CLIENT connects to mx.example.com:25
SERVER: 220 mx.example.com ESMTP ready

CLIENT: HELO verifier.local
SERVER: 250 OK

CLIENT: MAIL FROM:<verify@verifier.local>
SERVER: 250 OK

CLIENT: RCPT TO:<target@example.com>
SERVER: 250 OK        ← mailbox exists   → result: "valid"
     or 550 No such   ← mailbox missing  → result: "invalid"
     or 450 Try later ← greylisted       → result: "unknown"

CLIENT: QUIT
```

No email is ever sent. The connection is closed immediately after reading the `RCPT TO` response.

---

## Typo Detection

Uses the **Wagner-Fischer dynamic programming** implementation of Levenshtein distance. Compares the input domain against 10 well-known domains:

`gmail.com`, `yahoo.com`, `hotmail.com`, `outlook.com`, `icloud.com`, `protonmail.com`, `live.com`, `msn.com`, `me.com`, `aol.com`

A suggestion is made only when edit distance ≤ 2:

| Input domain   | Closest match | Distance | Suggestion?   |
| -------------- | ------------- | -------- | ------------- |
| `gmial.com`    | `gmail.com`   | 2        | ✅ yes        |
| `gmai.com`     | `gmail.com`   | 1        | ✅ yes        |
| `hotmial.com`  | `hotmail.com` | 2        | ✅ yes        |
| `gmail.com`    | `gmail.com`   | 0        | ❌ no (exact) |
| `fastmail.com` | `hotmail.com` | 3        | ❌ no         |

---

## Test Coverage

```
File            | Stmts  | Branch | Funcs  | Lines
----------------|--------|--------|--------|-------
didYouMean.js   | 100%   | 100%   | 100%   | 100%
verifyEmail.js  | 95.7%  | 90.6%  | 100%   | 95.5%
----------------|--------|--------|--------|-------
All files       | 97.2%  | 92.9%  | 100%   | 96.9%
```

All 46 tests run with **zero real network calls** — DNS and SMTP layers are fully mocked via `jest.unstable_mockModule`.

---

## Dependencies

| Package   | Role                      |
| --------- | ------------------------- |
| `express` | REST API server           |
| `dotenv`  | Environment config loader |
| `jest`    | Test runner               |
| `nodemon` | Dev server auto-reload    |

**No SMTP libraries** (e.g. nodemailer) are used. All network communication is implemented manually using Node's built-in `net` and `dns/promises` modules.

---

## Notes

- **Port 25 may be blocked** by your ISP or cloud provider. This is normal for consumer connections. The module will return `result: "unknown"` with `subresult: "smtp_connection_error"` in that case — not a bug.
- **Many providers block SMTP probing** (Gmail, Microsoft, etc.) and will return `unknown` regardless of whether the mailbox exists. This is a deliberate anti-spam measure on their end.
- The module is designed for backend use. Do not expose SMTP checking directly to end users at high volume — use a queue or rate limiter in production.
