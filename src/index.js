/**
 * index.js
 * Express API server exposing a POST /verify-email endpoint.
 * Bonus: wraps verifyEmail in a clean REST interface with request validation.
 */

import 'dotenv/config';
import express from 'express';
import { verifyEmail } from './verifyEmail.js';

const app = express();
const PORT = parseInt(process.env.PORT || '3000', 10);

app.use(express.json());

// ---------------------------------------------------------------------------
// Health check
// ---------------------------------------------------------------------------
app.get('/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// ---------------------------------------------------------------------------
// POST /verify-email
// Body: { "email": "user@example.com" }
// ---------------------------------------------------------------------------
app.post('/verify-email', async (req, res) => {
  const { email } = req.body;

  if (!email) {
    return res.status(400).json({
      error: 'Missing required field: email',
      code: 'MISSING_EMAIL',
    });
  }

  if (typeof email !== 'string') {
    return res.status(400).json({
      error: 'Field "email" must be a string',
      code: 'INVALID_TYPE',
    });
  }

  try {
    const result = await verifyEmail(email.trim());
    return res.json(result);
  } catch (err) {
    console.error('[verify-email] Unexpected error:', err);
    return res.status(500).json({
      error: 'Internal server error',
      code: 'INTERNAL_ERROR',
    });
  }
});

// ---------------------------------------------------------------------------
// Start server
// ---------------------------------------------------------------------------
app.listen(PORT, () => {
  console.log(`🚀 Email Verifier API running on http://localhost:${PORT}`);
  console.log(`   POST /verify-email  { "email": "user@example.com" }`);
  console.log(`   GET  /health`);
});

export default app;
