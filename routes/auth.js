// routes/auth.js
const express = require('express');
const router = express.Router();
const jwt = require('jsonwebtoken');

/**
 * POST /api/v1/auth/token
 * Generate a JWT token for API access.
 * 
 * In production, this should be protected by admin credentials.
 * For now, it uses a simple API key for token generation.
 * 
 * Body: { api_key: "your_pre_shared_api_key" }
 */
router.post('/token', (req, res) => {
  const { api_key, client_name } = req.body;

  // Pre-shared API key for token generation (store in .env)
  const VALID_API_KEY = process.env.TOKEN_API_KEY || 'VedaanCounter2027_SecureKey';

  if (!api_key || api_key !== VALID_API_KEY) {
    return res.status(401).json({
      success: false,
      error: 'Invalid API key.',
      message: 'Please provide the correct API key to generate a token.'
    });
  }

  // Create JWT payload
  const payload = {
    client: client_name || 'Swagatham_VAMS_Dashboard',
    role: 'footfall_reader',
    issued_at: new Date().toISOString()
  };

  // Sign the token
  const token = jwt.sign(payload, process.env.JWT_SECRET, {
    expiresIn: process.env.JWT_EXPIRY || '8760h' // 1 year default
  });

  res.json({
    success: true,
    data: {
      token: token,
      token_type: 'Bearer',
      expires_in: process.env.JWT_EXPIRY || '8760h',
      client: payload.client,
      message: 'Use this token in the Authorization header: Bearer <token>'
    }
  });
});

/**
 * GET /api/v1/auth/verify
 * Verify if a token is valid (useful for dashboard health checks)
 */
router.get('/verify', (req, res) => {
  const authHeader = req.headers.authorization;
  
  if (!authHeader) {
    return res.status(401).json({ success: false, valid: false, error: 'No token provided' });
  }

  const token = authHeader.split(' ')[1];
  
  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    res.json({ 
      success: true, 
      valid: true, 
      decoded: decoded 
    });
  } catch (err) {
    res.json({ 
      success: false, 
      valid: false, 
      error: err.message 
    });
  }
});

module.exports = router;