/**
 * verifyEmail.js
 * Main email verification orchestrator.
 *
 * Verification pipeline:
 *  1. Syntax validation (regex)
 *  2. Typo detection (Levenshtein / didYouMean)
 *  3. DNS MX record lookup
 *  4. SMTP-level mailbox check (TCP socket handshake)
 *
 * Returns a structured VerificationResult object.
 */

import dns from 'dns/promises';
import { checkSmtp } from './smtpClient.js';
import { getDidYouMean } from './didYouMean.js';

// ---------------------------------------------------------------------------
// Result code constants (numeric codes for downstream consumers)
// ---------------------------------------------------------------------------
export const RESULT_CODES = {
  VALID: 1,
  UNKNOWN: 3,
  INVALID: 6,
};

// ---------------------------------------------------------------------------
// In-memory MX record cache to avoid redundant DNS lookups
// TTL defaults to 5 minutes; configurable via env
// ---------------------------------------------------------------------------
const mxCache = new Map(); // key: domain → { records, expiresAt }
const CACHE_TTL = parseInt(process.env.CACHE_TTL_MS || '300000', 10);

/**
 * Resolves MX records for a domain, with in-memory caching.
 *
 * @param {string} domain
 * @returns {Promise<Array<{exchange: string, priority: number}>>}
 */
async function resolveMxCached(domain) {
  const now = Date.now();
  const cached = mxCache.get(domain);

  if (cached && cached.expiresAt > now) {
    return cached.records;
  }

  const records = await dns.resolveMx(domain);
  mxCache.set(domain, { records, expiresAt: now + CACHE_TTL });
  return records;
}

// ---------------------------------------------------------------------------
// Email syntax validation
// ---------------------------------------------------------------------------

/**
 * Validates the syntactic structure of an email address.
 * Rejects:
 *  - Missing @
 *  - Multiple @
 *  - Double dots (..)
 *  - Empty local part or domain
 *  - Invalid characters in local/domain parts
 *
 * @param {string} email
 * @returns {{ valid: boolean, reason: string|null }}
 */
export function validateSyntax(email) {
  if (!email || typeof email !== 'string') {
    return { valid: false, reason: 'Email must be a non-empty string' };
  }

  // Reject excessively long emails (RFC 5321 limit: 320 chars total)
  if (email.length > 254) {
    return { valid: false, reason: 'Email exceeds maximum length of 254 characters' };
  }

  // Count @ symbols — must be exactly one
  const atCount = (email.match(/@/g) || []).length;
  if (atCount === 0) {
    return { valid: false, reason: 'Missing @ symbol' };
  }
  if (atCount > 1) {
    return { valid: false, reason: 'Multiple @ symbols found' };
  }

  // Reject double dots anywhere in the email
  if (email.includes('..')) {
    return { valid: false, reason: 'Double dots (..) are not allowed' };
  }

  // Split into local and domain parts
  const [local, domain] = email.split('@');

  if (!local || local.length === 0) {
    return { valid: false, reason: 'Local part (before @) is empty' };
  }

  if (!domain || domain.length === 0) {
    return { valid: false, reason: 'Domain part (after @) is empty' };
  }

  // Validate local part: allow alphanumeric and common special chars
  const localRegex = /^[a-zA-Z0-9._%+\-'!#$&*/=?^`{|}~]+$/;
  if (!localRegex.test(local)) {
    return { valid: false, reason: 'Invalid characters in local part' };
  }

  // Validate domain: must have at least one dot, no leading/trailing hyphens
  const domainRegex = /^[a-zA-Z0-9]([a-zA-Z0-9\-]{0,61}[a-zA-Z0-9])?(\.[a-zA-Z0-9]([a-zA-Z0-9\-]{0,61}[a-zA-Z0-9])?)*\.[a-zA-Z]{2,}$/;
  if (!domainRegex.test(domain)) {
    return { valid: false, reason: 'Invalid domain format' };
  }

  return { valid: true, reason: null };
}

// ---------------------------------------------------------------------------
// Main verifyEmail function
// ---------------------------------------------------------------------------

/**
 * @typedef {Object} VerificationResult
 * @property {string}      email         - The input email address
 * @property {'valid'|'invalid'|'unknown'} result - Human-readable result
 * @property {number}      resultcode    - Numeric code: 1=valid, 3=unknown, 6=invalid
 * @property {string}      subresult     - Detailed reason/stage for the result
 * @property {string}      domain        - Extracted domain part
 * @property {string[]}    mxRecords     - Resolved MX hostnames (sorted by priority)
 * @property {number}      executiontime - Total ms taken
 * @property {string|null} error         - Error message if something failed
 * @property {string}      timestamp     - ISO 8601 timestamp of when verification ran
 * @property {string}      [didyoumean]  - Suggested correction if typo detected
 */

/**
 * Verifies whether an email address is likely deliverable by:
 *  1. Validating syntax
 *  2. Checking for common domain typos
 *  3. Performing a DNS MX lookup
 *  4. Performing an SMTP-level handshake check
 *
 * @param {string} email            - The email address to verify
 * @param {object} [smtpOptions]    - Optional overrides forwarded to checkSmtp
 * @returns {Promise<VerificationResult>}
 */
export async function verifyEmail(email, smtpOptions = {}) {
  const startTime = Date.now();
  const timestamp = new Date().toISOString();

  /**
   * Helper: builds the final result object.
   */
  const buildResult = ({ result, resultcode, subresult, domain = '', mxRecords = [], error = null, didyoumean }) => {
    const base = {
      email: email ?? '',
      result,
      resultcode,
      subresult,
      domain,
      mxRecords,
      executiontime: Date.now() - startTime,
      error,
      timestamp,
    };
    if (didyoumean) base.didyoumean = didyoumean;
    return base;
  };

  // ── Step 1: Syntax Validation ─────────────────────────────────────────────
  const syntaxCheck = validateSyntax(email);

  if (!syntaxCheck.valid) {
    return buildResult({
      result: 'invalid',
      resultcode: RESULT_CODES.INVALID,
      subresult: 'invalid_syntax',
      error: syntaxCheck.reason,
    });
  }

  const domain = email.split('@')[1].toLowerCase();

  // ── Step 2: Typo Detection ────────────────────────────────────────────────
  const suggestion = getDidYouMean(email);
  if (suggestion) {
    return buildResult({
      result: 'invalid',
      resultcode: RESULT_CODES.INVALID,
      subresult: 'typo_detected',
      domain,
      error: null,
      didyoumean: suggestion,
    });
  }

  // ── Step 3: DNS MX Record Lookup ──────────────────────────────────────────
  let mxRecords = [];

  try {
    const records = await resolveMxCached(domain);

    if (!records || records.length === 0) {
      return buildResult({
        result: 'invalid',
        resultcode: RESULT_CODES.INVALID,
        subresult: 'no_mx_records',
        domain,
        mxRecords: [],
        error: 'No MX records found for domain',
      });
    }

    // Sort by priority (lower = higher priority in SMTP)
    const sorted = [...records].sort((a, b) => a.priority - b.priority);
    mxRecords = sorted.map((r) => r.exchange);

  } catch (err) {
    // DNS errors (ENOTFOUND, ENODATA, ETIMEOUT, etc.) → unknown
    const isHardFail = err.code === 'ENOTFOUND' || err.code === 'ENODATA';
    return buildResult({
      result: isHardFail ? 'invalid' : 'unknown',
      resultcode: isHardFail ? RESULT_CODES.INVALID : RESULT_CODES.UNKNOWN,
      subresult: isHardFail ? 'dns_domain_not_found' : 'dns_lookup_error',
      domain,
      mxRecords: [],
      error: err.message,
    });
  }

  // ── Step 4: SMTP Verification ─────────────────────────────────────────────
  // Try MX hosts in priority order; stop on the first definitive answer
  let smtpResult = null;

  for (const mxHost of mxRecords) {
    try {
      const result = await checkSmtp(email, mxHost, smtpOptions);

      // If we got a definitive answer (valid or invalid), stop trying
      if (result.result === 'valid' || result.result === 'invalid') {
        smtpResult = result;
        break;
      }

      // For unknown (timeout, temp fail), try the next MX host
      smtpResult = result;

    } catch (err) {
      smtpResult = {
        result: 'unknown',
        subresult: 'smtp_exception',
        code: null,
        error: err.message,
      };
    }
  }

  // Use SMTP result to compose final output
  const finalResult = smtpResult || { result: 'unknown', subresult: 'smtp_no_response', code: null, error: 'No SMTP response received' };

  return buildResult({
    result: finalResult.result,
    resultcode: RESULT_CODES[finalResult.result.toUpperCase()] ?? RESULT_CODES.UNKNOWN,
    subresult: finalResult.subresult,
    domain,
    mxRecords,
    error: finalResult.error,
  });
}

/**
 * Clears the in-memory MX record cache.
 * Exported for use in tests to ensure full isolation between test cases.
 *
 * @returns {void}
 */
export function clearMxCache() {
  mxCache.clear();
}
