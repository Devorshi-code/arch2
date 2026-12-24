// routes/footfall.js
const express = require('express');
const router = express.Router();
const { authenticateJWT } = require('../middleware/auth');

// This function receives the MockDB reference from server.js
let getMockDB = () => ({ events: [], enter: 0, leave: 0 });
let getCurrentConfig = () => null;

// Setter function called from server.js
function setDependencies(dbGetter, configGetter) {
  getMockDB = dbGetter;
  getCurrentConfig = configGetter;
}

/**
 * GET /api/v1/footfall
 * Returns current footfall counts, recent events, and camera config.
 * PROTECTED: Requires valid JWT token.
 */
router.get('/footfall', authenticateJWT, (req, res) => {
  const db = getMockDB();
  const config = getCurrentConfig();

  // Calculate current occupancy (entered - left)
  const currentOccupancy = Math.max(0, db.enter - db.leave);

  // Get last 50 events for recent activity
  const recentEvents = db.events.slice(-50).reverse();

  // Calculate today's stats
  const today = new Date().toISOString().split('T')[0];
  const todayEvents = db.events.filter(ev => ev.timestamp && ev.timestamp.startsWith(today));
  const todayEnter = todayEvents.filter(ev => ev.direction === 'ENTER').length;
  const todayLeave = todayEvents.filter(ev => ev.direction === 'LEAVE').length;

  const response = {
    success: true,
    timestamp: new Date().toISOString(),
    data: {
      live_counts: {
        total_entered: db.enter,
        total_left: db.leave,
        current_occupancy: currentOccupancy,
        net_footfall: db.enter // Total unique visitors who entered
      },
      today_summary: {
        date: today,
        entered: todayEnter,
        left: todayLeave,
        currently_inside: Math.max(0, todayEnter - todayLeave)
      },
      camera_info: config ? {
        ip: config.camera?.ip || 'N/A',
        line_x: config.line_x || 0,
        rtsp_url: config.rtsp ? '[REDACTED]' : 'N/A',
        status: 'ACTIVE'
      } : {
        status: 'INACTIVE',
        message: 'No active counting session'
      },
      recent_events: recentEvents.map(ev => ({
        direction: ev.direction,
        track_id: ev.track_id,
        timestamp: ev.timestamp,
        bbox: ev.bbox || null
      })),
      meta: {
        total_events_recorded: db.events.length,
        api_version: '1.0.0',
        source: 'Vedaan People Counter - CCTV Integration'
      }
    }
  };

  res.json(response);
});

/**
 * GET /api/v1/footfall/summary
 * Lightweight endpoint - returns only counts (for dashboards that poll frequently)
 * PROTECTED: Requires valid JWT token.
 */
router.get('/footfall/summary', authenticateJWT, (req, res) => {
  const db = getMockDB();
  const config = getCurrentConfig();

  res.json({
    success: true,
    timestamp: new Date().toISOString(),
    data: {
      entered: db.enter,
      left: db.leave,
      occupancy: db.enter - db.leave,
      camera_active: config !== null,
      last_updated: db.events.length > 0 
        ? db.events[db.events.length - 1].timestamp 
        : null
    }
  });
});

/**
 * GET /api/v1/footfall/events
 * Returns paginated events
 * PROTECTED: Requires valid JWT token.
 * Query params: page (default 1), limit (default 20)
 */
router.get('/footfall/events', authenticateJWT, (req, res) => {
  const db = getMockDB();
  const page = parseInt(req.query.page) || 1;
  const limit = Math.min(parseInt(req.query.limit) || 20, 100);
  const startIndex = (page - 1) * limit;
  const endIndex = startIndex + limit;

  const paginatedEvents = db.events.slice().reverse().slice(startIndex, endIndex);

  res.json({
    success: true,
    data: {
      events: paginatedEvents,
      pagination: {
        current_page: page,
        limit: limit,
        total_events: db.events.length,
        total_pages: Math.ceil(db.events.length / limit)
      }
    }
  });
});

module.exports = { router, setDependencies };