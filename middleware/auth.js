// middleware/auth.js
const jwt = require('jsonwebtoken');

// JWT Verification Middleware
function authenticateJWT(req, res, next) {
  const authHeader = req.headers.authorization;

  if (!authHeader) {
    return res.status(401).json({
      success: false,
      error: 'Access denied. No token provided.',
      message: 'Please provide a valid JWT token in the Authorization header.'
    });
  }

  // Expected format: "Bearer <token>"
  const parts = authHeader.split(' ');
  if (parts.length !== 2 || parts[0] !== 'Bearer') {
    return res.status(401).json({
      success: false,
      error: 'Invalid token format.',
      message: 'Use format: Authorization: Bearer <your_token>'
    });
  }

  const token = parts[1];

  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    req.user = decoded; // Attach decoded info to request
    next();
  } catch (err) {
    if (err.name === 'TokenExpiredError') {
      return res.status(401).json({
        success: false,
        error: 'Token expired.',
        message: 'Please request a new token.'
      });
    }
    return res.status(403).json({
      success: false,
      error: 'Invalid token.',
      message: 'The provided token is not valid.'
    });
  }
}

// Optional: Role-based authorization (for future use)
function authorizeRole(...roles) {
  return (req, res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
      return res.status(403).json({
        success: false,
        error: 'Insufficient permissions.'
      });
    }
    next();
  };
}

module.exports = { authenticateJWT, authorizeRole };