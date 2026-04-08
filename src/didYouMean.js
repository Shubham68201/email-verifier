/**
 * didYouMean.js
 * Typo detection for email addresses using Levenshtein distance algorithm.
 * Suggests corrections for common domain typos (e.g. gmial.com → gmail.com).
 */

// List of well-known domains to compare against
const KNOWN_DOMAINS = [
  'gmail.com',
  'yahoo.com',
  'hotmail.com',
  'outlook.com',
  'icloud.com',
  'protonmail.com',
  'live.com',
  'msn.com',
  'me.com',
  'aol.com',
];

/**
 * Computes the Levenshtein edit distance between two strings.
 * Uses the classic dynamic programming approach (Wagner-Fischer algorithm).
 *
 * @param {string} a - First string
 * @param {string} b - Second string
 * @returns {number} The minimum number of single-character edits required to transform a into b
 */
export function levenshteinDistance(a, b) {
  const m = a.length;
  const n = b.length;

  // Create a 2D DP matrix of size (m+1) x (n+1)
  const dp = Array.from({ length: m + 1 }, (_, i) =>
    Array.from({ length: n + 1 }, (_, j) => {
      if (i === 0) return j; // Cost of inserting j characters
      if (j === 0) return i; // Cost of deleting i characters
      return 0;
    })
  );

  // Fill in the rest of the matrix
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      if (a[i - 1] === b[j - 1]) {
        // Characters match — no edit needed
        dp[i][j] = dp[i - 1][j - 1];
      } else {
        // Take minimum of: substitution, deletion, insertion
        dp[i][j] = 1 + Math.min(
          dp[i - 1][j - 1], // substitution
          dp[i - 1][j],     // deletion
          dp[i][j - 1]      // insertion
        );
      }
    }
  }

  return dp[m][n];
}

/**
 * Checks if the domain portion of an email looks like a typo
 * and suggests the most likely correct domain.
 *
 * @param {string} email - The email address to inspect
 * @returns {string|null} A corrected email suggestion, or null if no typo detected
 */
export function getDidYouMean(email) {
  if (!email || typeof email !== 'string') return null;

  const atIndex = email.lastIndexOf('@');
  if (atIndex === -1) return null;

  const localPart = email.slice(0, atIndex);
  const domain = email.slice(atIndex + 1).toLowerCase();

  // If the domain already matches a known good domain exactly, no suggestion needed
  if (KNOWN_DOMAINS.includes(domain)) return null;

  let closestDomain = null;
  let minDistance = Infinity;

  for (const known of KNOWN_DOMAINS) {
    const dist = levenshteinDistance(domain, known);
    if (dist < minDistance) {
      minDistance = dist;
      closestDomain = known;
    }
  }

  // Only suggest if edit distance is 1 or 2 (likely a typo)
  if (minDistance <= 2 && closestDomain !== null) {
    return `${localPart}@${closestDomain}`;
  }

  return null;
}
