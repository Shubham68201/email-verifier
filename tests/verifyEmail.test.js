/**
 * verifyEmail.test.js
 * Comprehensive unit tests for the Email Verification Module.
 *
 * Coverage:
 *  - Syntax validation (valid/invalid cases)
 *  - Typo detection (didYouMean)
 *  - SMTP response interpretation (250/550/450/timeout/error)
 *  - DNS MX lookup (success/no records/error)
 *  - Edge cases (null, undefined, empty string, very long email)
 *
 * SMTP and DNS layers are fully mocked — no real network calls.
 */

import { jest } from '@jest/globals';

// ── Mock dns/promises BEFORE importing verifyEmail ───────────────────────────
// Jest hoists mocks, but with ESM we need to set them up before the import
const mockResolveMx = jest.fn();

jest.unstable_mockModule('dns/promises', () => ({
  default: { resolveMx: mockResolveMx },
  resolveMx: mockResolveMx,
}));

// ── Mock smtpClient BEFORE importing verifyEmail ─────────────────────────────
const mockCheckSmtp = jest.fn();

jest.unstable_mockModule('../src/smtpClient.js', () => ({
  checkSmtp: mockCheckSmtp,
  SMTP_CODES: { READY: 220, OK: 250, TEMP_FAIL: 450, NOT_FOUND: 550 },
  SMTP_RESULTS: { VALID: 'valid', INVALID: 'invalid', UNKNOWN: 'unknown' },
}));

// ── Now import the modules under test ────────────────────────────────────────
const { verifyEmail, validateSyntax, RESULT_CODES, clearMxCache } = await import('../src/verifyEmail.js');
const { getDidYouMean, levenshteinDistance } = await import('../src/didYouMean.js');

// ── Helpers ───────────────────────────────────────────────────────────────────

/** Returns a standard successful MX mock response */
const goodMx = () =>
  mockResolveMx.mockResolvedValue([{ exchange: 'mail.example.com', priority: 10 }]);

/** Returns a standard successful SMTP mock response (250 OK) */
const goodSmtp = () =>
  mockCheckSmtp.mockResolvedValue({ result: 'valid', subresult: 'smtp_ok', code: 250, error: null });

// =============================================================================
// Part 1 — validateSyntax()
// =============================================================================
describe('validateSyntax()', () => {
  test('✅ Valid standard email passes syntax check', () => {
    expect(validateSyntax('user@example.com')).toEqual({ valid: true, reason: null });
  });

  test('✅ Valid email with subdomain passes', () => {
    expect(validateSyntax('user@mail.example.co.uk')).toEqual({ valid: true, reason: null });
  });

  test('✅ Valid email with dots in local part passes', () => {
    expect(validateSyntax('first.last@example.com')).toEqual({ valid: true, reason: null });
  });

  test('✅ Valid email with plus addressing passes', () => {
    expect(validateSyntax('user+tag@example.com')).toEqual({ valid: true, reason: null });
  });

  test('❌ Missing @ symbol is rejected', () => {
    const result = validateSyntax('userexample.com');
    expect(result.valid).toBe(false);
    expect(result.reason).toMatch(/@ symbol/i);
  });

  test('❌ Multiple @ symbols are rejected', () => {
    const result = validateSyntax('user@@example.com');
    expect(result.valid).toBe(false);
    expect(result.reason).toMatch(/multiple @/i);
  });

  test('❌ Double dots (..) are rejected', () => {
    const result = validateSyntax('user..name@example.com');
    expect(result.valid).toBe(false);
    expect(result.reason).toMatch(/double dots/i);
  });

  test('❌ Missing local part (starts with @) is rejected', () => {
    const result = validateSyntax('@example.com');
    expect(result.valid).toBe(false);
    expect(result.reason).toMatch(/local part/i);
  });

  test('❌ Missing domain part is rejected', () => {
    const result = validateSyntax('user@');
    expect(result.valid).toBe(false);
    expect(result.reason).toMatch(/domain part/i);
  });

  test('❌ Invalid domain format (no TLD) is rejected', () => {
    const result = validateSyntax('user@example');
    expect(result.valid).toBe(false);
    expect(result.reason).toMatch(/domain format/i);
  });

  test('❌ Email longer than 254 characters is rejected', () => {
    const longEmail = 'a'.repeat(249) + '@x.com'; // 255 chars, exceeds 254 limit
    const result = validateSyntax(longEmail);
    expect(result.valid).toBe(false);
    expect(result.reason).toMatch(/254/);
  });

  test('❌ Empty string is rejected', () => {
    expect(validateSyntax('')).toMatchObject({ valid: false });
  });

  test('❌ null is rejected', () => {
    expect(validateSyntax(null)).toMatchObject({ valid: false });
  });

  test('❌ undefined is rejected', () => {
    expect(validateSyntax(undefined)).toMatchObject({ valid: false });
  });
});

// =============================================================================
// Part 2 — getDidYouMean() / levenshteinDistance()
// =============================================================================
describe('levenshteinDistance()', () => {
  test('Identical strings have distance 0', () => {
    expect(levenshteinDistance('gmail.com', 'gmail.com')).toBe(0);
  });

  test('Single substitution has distance 1', () => {
    expect(levenshteinDistance('gmail.com', 'gmai1.com')).toBe(1);
  });

  test('Two transpositions have distance 2', () => {
    expect(levenshteinDistance('gmial.com', 'gmail.com')).toBe(2);
  });

  test('Completely different strings have high distance', () => {
    expect(levenshteinDistance('gmail.com', 'yahoo.com')).toBeGreaterThan(2);
  });
});

describe('getDidYouMean()', () => {
  test('Returns suggestion for gmial.com → gmail.com', () => {
    expect(getDidYouMean('user@gmial.com')).toBe('user@gmail.com');
  });

  test('Returns suggestion for gmai.com (1 char missing)', () => {
    expect(getDidYouMean('user@gmai.com')).toBe('user@gmail.com');
  });

  test('Returns suggestion for hotmial.com → hotmail.com', () => {
    expect(getDidYouMean('user@hotmial.com')).toBe('user@hotmail.com');
  });

  test('Returns suggestion for yaho.com → yahoo.com', () => {
    expect(getDidYouMean('user@yaho.com')).toBe('user@yahoo.com');
  });

  test('Returns null for correct gmail.com (no typo)', () => {
    expect(getDidYouMean('user@gmail.com')).toBeNull();
  });

  test('Returns null for completely different domain (distance > 2)', () => {
    expect(getDidYouMean('user@mycorporatedomain.com')).toBeNull();
  });

  test('Returns null for null input', () => {
    expect(getDidYouMean(null)).toBeNull();
  });

  test('Returns null for email without @', () => {
    expect(getDidYouMean('notanemail')).toBeNull();
  });
});

// =============================================================================
// Part 3 — verifyEmail() — full integration (DNS + SMTP mocked)
// =============================================================================
describe('verifyEmail() — SMTP response handling', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    clearMxCache();
    // By default, MX lookup succeeds
    goodMx();
  });

  test('250 response → result is valid, resultcode 1', async () => {
    goodSmtp();
    const result = await verifyEmail('user@example.com');
    expect(result.result).toBe('valid');
    expect(result.resultcode).toBe(RESULT_CODES.VALID);
    expect(result.subresult).toBe('smtp_ok');
  });

  test('550 response → result is invalid, resultcode 6', async () => {
    mockCheckSmtp.mockResolvedValue({ result: 'invalid', subresult: 'smtp_mailbox_not_found', code: 550, error: '550 No such user' });
    const result = await verifyEmail('nobody@example.com');
    expect(result.result).toBe('invalid');
    expect(result.resultcode).toBe(RESULT_CODES.INVALID);
    expect(result.subresult).toBe('smtp_mailbox_not_found');
  });

  test('450 greylisting → result is unknown, resultcode 3', async () => {
    mockCheckSmtp.mockResolvedValue({ result: 'unknown', subresult: 'smtp_temp_fail', code: 450, error: '450 Try again later' });
    const result = await verifyEmail('user@example.com');
    expect(result.result).toBe('unknown');
    expect(result.resultcode).toBe(RESULT_CODES.UNKNOWN);
    expect(result.subresult).toBe('smtp_temp_fail');
  });

  test('SMTP timeout → result is unknown', async () => {
    mockCheckSmtp.mockResolvedValue({ result: 'unknown', subresult: 'smtp_timeout', code: null, error: 'Connection timed out' });
    const result = await verifyEmail('user@example.com');
    expect(result.result).toBe('unknown');
    expect(result.subresult).toBe('smtp_timeout');
    expect(result.error).toBe('Connection timed out');
  });

  test('SMTP connection error → result is unknown', async () => {
    mockCheckSmtp.mockResolvedValue({ result: 'unknown', subresult: 'smtp_connection_error', code: null, error: 'ECONNREFUSED' });
    const result = await verifyEmail('user@example.com');
    expect(result.result).toBe('unknown');
    expect(result.subresult).toBe('smtp_connection_error');
  });
});

describe('verifyEmail() — DNS layer', () => {
  beforeEach(() => { jest.clearAllMocks(); clearMxCache(); });

  test('No MX records → invalid with subresult no_mx_records', async () => {
    mockResolveMx.mockResolvedValue([]);
    const result = await verifyEmail('user@nomx.com');
    expect(result.result).toBe('invalid');
    expect(result.subresult).toBe('no_mx_records');
    expect(result.mxRecords).toEqual([]);
  });

  test('DNS ENOTFOUND → invalid with subresult dns_domain_not_found', async () => {
    const err = new Error('getaddrinfo ENOTFOUND');
    err.code = 'ENOTFOUND';
    mockResolveMx.mockRejectedValue(err);
    const result = await verifyEmail('user@totallyfakedomain12345.com');
    expect(result.result).toBe('invalid');
    expect(result.subresult).toBe('dns_domain_not_found');
  });

  test('Generic DNS error → unknown with subresult dns_lookup_error', async () => {
    const err = new Error('DNS server unreachable');
    err.code = 'ETIMEOUT';
    mockResolveMx.mockRejectedValue(err);
    const result = await verifyEmail('user@example.com');
    expect(result.result).toBe('unknown');
    expect(result.subresult).toBe('dns_lookup_error');
  });

  test('MX records are sorted by priority in result', async () => {
    mockResolveMx.mockResolvedValue([
      { exchange: 'mx2.example.com', priority: 20 },
      { exchange: 'mx1.example.com', priority: 10 },
    ]);
    goodSmtp();
    const result = await verifyEmail('user@example.com');
    expect(result.mxRecords[0]).toBe('mx1.example.com');
    expect(result.mxRecords[1]).toBe('mx2.example.com');
  });
});

describe('verifyEmail() — syntax failures (no DNS/SMTP calls)', () => {
  beforeEach(() => { jest.clearAllMocks(); clearMxCache(); });

  test('Invalid syntax → returns invalid without calling DNS', async () => {
    const result = await verifyEmail('notanemail');
    expect(result.result).toBe('invalid');
    expect(result.subresult).toBe('invalid_syntax');
    expect(mockResolveMx).not.toHaveBeenCalled();
    expect(mockCheckSmtp).not.toHaveBeenCalled();
  });

  test('Empty string → invalid_syntax without network calls', async () => {
    const result = await verifyEmail('');
    expect(result.result).toBe('invalid');
    expect(mockResolveMx).not.toHaveBeenCalled();
  });

  test('null input → invalid_syntax without network calls', async () => {
    const result = await verifyEmail(null);
    expect(result.result).toBe('invalid');
    expect(mockResolveMx).not.toHaveBeenCalled();
  });

  test('undefined input → invalid_syntax without network calls', async () => {
    const result = await verifyEmail(undefined);
    expect(result.result).toBe('invalid');
    expect(mockResolveMx).not.toHaveBeenCalled();
  });

  test('Very long email (>320 chars) → invalid_syntax', async () => {
    const long = 'a'.repeat(249) + '@example.com'; // >254 chars
    const result = await verifyEmail(long);
    expect(result.result).toBe('invalid');
    expect(result.subresult).toBe('invalid_syntax');
  });
});

describe('verifyEmail() — typo detection', () => {
  beforeEach(() => { jest.clearAllMocks(); clearMxCache(); });

  test('gmial.com typo → invalid with typo_detected and didyoumean', async () => {
    const result = await verifyEmail('user@gmial.com');
    expect(result.result).toBe('invalid');
    expect(result.subresult).toBe('typo_detected');
    expect(result.didyoumean).toBe('user@gmail.com');
    // Typo is caught before DNS — no MX lookup should happen
    expect(mockResolveMx).not.toHaveBeenCalled();
  });

  test('hotmial.com typo → suggests hotmail.com', async () => {
    const result = await verifyEmail('test@hotmial.com');
    expect(result.subresult).toBe('typo_detected');
    expect(result.didyoumean).toBe('test@hotmail.com');
  });

  test('No didyoumean field for valid domain', async () => {
    goodMx();
    goodSmtp();
    const result = await verifyEmail('user@example.com');
    expect(result.didyoumean).toBeUndefined();
  });
});

describe('verifyEmail() — response shape', () => {
  beforeEach(() => { jest.clearAllMocks(); clearMxCache(); });

  test('Result always contains all required fields', async () => {
    goodMx();
    goodSmtp();
    const result = await verifyEmail('user@example.com');

    expect(result).toHaveProperty('email');
    expect(result).toHaveProperty('result');
    expect(result).toHaveProperty('resultcode');
    expect(result).toHaveProperty('subresult');
    expect(result).toHaveProperty('domain');
    expect(result).toHaveProperty('mxRecords');
    expect(result).toHaveProperty('executiontime');
    expect(result).toHaveProperty('timestamp');
    expect(result).toHaveProperty('error');

    expect(typeof result.executiontime).toBe('number');
    expect(result.executiontime).toBeGreaterThanOrEqual(0);
    expect(new Date(result.timestamp).toISOString()).toBe(result.timestamp);
    expect(Array.isArray(result.mxRecords)).toBe(true);
  });

  test('domain is extracted correctly', async () => {
    goodMx();
    goodSmtp();
    const result = await verifyEmail('user@EXAMPLE.COM');
    expect(result.domain).toBe('example.com');
  });

  test('email field echoes back the input', async () => {
    const input = 'user@example.com';
    goodMx();
    goodSmtp();
    const result = await verifyEmail(input);
    expect(result.email).toBe(input);
  });
});
