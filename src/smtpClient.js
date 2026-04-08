/**
 * smtpClient.js
 * Low-level SMTP email verification using raw TCP sockets (net module).
 * Does NOT send any email — only performs the handshake up to RCPT TO
 * to check if the mailbox exists on the remote server.
 *
 * SMTP Handshake Flow:
 *  1. Connect to MX host on port 25
 *  2. Read server banner (220)
 *  3. Send: HELO <domain>           → expect 250
 *  4. Send: MAIL FROM:<sender>      → expect 250
 *  5. Send: RCPT TO:<target>        → key response:
 *       250 = mailbox exists (valid)
 *       550 = mailbox not found (invalid)
 *       450 = greylisted / temp failure (unknown)
 *  6. Send: QUIT and close socket
 */

import net from 'net';

// SMTP response code constants
export const SMTP_CODES = {
  READY: 220,
  OK: 250,
  TEMP_FAIL: 450,
  NOT_FOUND: 550,
};

// Result enum values matching the expected response schema
export const SMTP_RESULTS = {
  VALID: 'valid',
  INVALID: 'invalid',
  UNKNOWN: 'unknown',
};

// Default SMTP configuration (can be overridden via options)
const DEFAULT_OPTIONS = {
  port: parseInt(process.env.SMTP_PORT || '25', 10),
  timeout: parseInt(process.env.SMTP_TIMEOUT_MS || '10000', 10),
  heloDomain: process.env.HELO_DOMAIN || 'verifier.local',
  mailFrom: process.env.MAIL_FROM || 'verify@verifier.local',
};

/**
 * Performs an SMTP-level mailbox existence check by:
 * - Opening a raw TCP socket to the MX host
 * - Completing HELO → MAIL FROM → RCPT TO handshake
 * - Reading the RCPT TO response code to determine validity
 *
 * @param {string} email     - The email address to verify
 * @param {string} mxHost    - The MX hostname to connect to
 * @param {object} [options] - Optional overrides for port, timeout, heloDomain, mailFrom
 * @returns {Promise<{ result: string, subresult: string, code: number|null, error: string|null }>}
 */
export async function checkSmtp(email, mxHost, options = {}) {
  const config = { ...DEFAULT_OPTIONS, ...options };

  return new Promise((resolve) => {
    let resolved = false;
    let buffer = '';

    /**
     * Safely resolves the promise exactly once.
     * Ensures the socket is destroyed before resolving.
     */
    const finish = (result) => {
      if (resolved) return;
      resolved = true;
      try { socket.destroy(); } catch (_) { /* ignore */ }
      resolve(result);
    };

    // Create TCP socket — this is the core networking layer
    const socket = net.createConnection({ host: mxHost, port: config.port });

    // Set connection + idle timeout
    socket.setTimeout(config.timeout);

    // Track which SMTP command we are currently waiting for a response to
    // Phases: 'banner' → 'helo' → 'mail_from' → 'rcpt_to' → 'quit'
    let phase = 'banner';

    /**
     * Sends a raw SMTP command over the socket.
     * SMTP protocol requires CRLF line endings.
     */
    const send = (cmd) => {
      socket.write(`${cmd}\r\n`);
    };

    // --- Socket event handlers ---

    socket.on('connect', () => {
      // TCP connection established; waiting for server banner (220)
      phase = 'banner';
    });

    socket.on('data', (chunk) => {
      // Accumulate data in buffer (responses may arrive in multiple chunks)
      buffer += chunk.toString();

      // SMTP uses CRLF-terminated lines; process each complete line
      const lines = buffer.split('\r\n');
      buffer = lines.pop(); // Keep incomplete last chunk for next data event

      for (const line of lines) {
        if (!line) continue;

        // Parse the 3-digit SMTP response code from the start of the line
        const code = parseInt(line.slice(0, 3), 10);

        // Multi-line SMTP responses use "NNN-" prefix; only act on final line "NNN "
        const isFinalLine = line[3] === ' ' || line.length === 3;
        if (!isFinalLine) continue;

        handleResponse(code, line);
      }
    });

    /**
     * State machine: decides what to do based on current phase and response code.
     */
    const handleResponse = (code, line) => {
      switch (phase) {
        case 'banner':
          // Server should greet us with 220
          if (code === SMTP_CODES.READY) {
            phase = 'helo';
            send(`HELO ${config.heloDomain}`);
          } else {
            // Unexpected banner — treat as unknown
            finish({ result: SMTP_RESULTS.UNKNOWN, subresult: 'smtp_unexpected_banner', code, error: line });
          }
          break;

        case 'helo':
          // Server acknowledged our HELO with 250
          if (code === SMTP_CODES.OK) {
            phase = 'mail_from';
            send(`MAIL FROM:<${config.mailFrom}>`);
          } else {
            finish({ result: SMTP_RESULTS.UNKNOWN, subresult: 'smtp_helo_rejected', code, error: line });
          }
          break;

        case 'mail_from':
          // Server accepted our MAIL FROM with 250
          if (code === SMTP_CODES.OK) {
            phase = 'rcpt_to';
            send(`RCPT TO:<${email}>`);
          } else {
            finish({ result: SMTP_RESULTS.UNKNOWN, subresult: 'smtp_mail_from_rejected', code, error: line });
          }
          break;

        case 'rcpt_to':
          // This is the KEY check — does the mailbox exist?
          phase = 'quit';
          send('QUIT');

          if (code === SMTP_CODES.OK) {
            // 250: Mailbox accepted → valid
            finish({ result: SMTP_RESULTS.VALID, subresult: 'smtp_ok', code, error: null });
          } else if (code >= 500 && code < 600) {
            // 5xx: Permanent failure → mailbox does not exist → invalid
            finish({ result: SMTP_RESULTS.INVALID, subresult: 'smtp_mailbox_not_found', code, error: line });
          } else if (code >= 400 && code < 500) {
            // 4xx: Temporary failure (greylisting etc.) → unknown
            finish({ result: SMTP_RESULTS.UNKNOWN, subresult: 'smtp_temp_fail', code, error: line });
          } else {
            finish({ result: SMTP_RESULTS.UNKNOWN, subresult: 'smtp_unexpected_response', code, error: line });
          }
          break;

        case 'quit':
          // Server responded to QUIT — socket will close naturally
          break;

        default:
          finish({ result: SMTP_RESULTS.UNKNOWN, subresult: 'smtp_state_error', code: null, error: 'Unexpected state' });
      }
    };

    socket.on('timeout', () => {
      finish({ result: SMTP_RESULTS.UNKNOWN, subresult: 'smtp_timeout', code: null, error: 'Connection timed out' });
    });

    socket.on('error', (err) => {
      finish({ result: SMTP_RESULTS.UNKNOWN, subresult: 'smtp_connection_error', code: null, error: err.message });
    });

    socket.on('close', () => {
      // If socket closes without us having resolved (e.g. server hung up early)
      if (!resolved) {
        finish({ result: SMTP_RESULTS.UNKNOWN, subresult: 'smtp_connection_closed', code: null, error: 'Connection closed unexpectedly' });
      }
    });
  });
}
