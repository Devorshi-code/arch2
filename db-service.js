// db-service.js - FINAL ROUTE FIX
const express = require('express');
const fs = require('fs');
const path = require('path');
const cors = require('cors');
const jwt = require('jsonwebtoken');
require('dotenv').config();

const app = express();
const PORT = 3001;
const DB_FILE = path.join(__dirname, 'footfall_db.json');

app.use(express.json());

// --- BULLETPROOF CORS HEADERS ---
app.use((req, res, next) => {
    res.header('Access-Control-Allow-Origin', '*');
    res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, OPTIONS');
    res.header('Access-Control-Allow-Headers', 'Origin, X-Requested-With, Content-Type, Accept, Authorization');
    if (req.method === 'OPTIONS') return res.sendStatus(200);
    next();
});

// --- DATABASE INITIALIZATION ---
if (!fs.existsSync(DB_FILE)) {
    const initialData = {
        live_counts: { total_entered: 0, total_left: 0, current_occupancy: 0, live_head_count: 0 },
        recent_events: [],
        camera_info: { status: 'INACTIVE', ip: 'N/A', line_x: 0 },
        last_updated: null
    };
    fs.writeFileSync(DB_FILE, JSON.stringify(initialData, null, 2));
}

const readDB = () => JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
const writeDB = (data) => fs.writeFileSync(DB_FILE, JSON.stringify(data, null, 2));

// --- JWT MIDDLEWARE ---
function authenticateJWT(req, res, next) {
    const authHeader = req.headers.authorization;
    if (!authHeader) return res.status(401).json({ success: false, error: 'No token provided' });
    
    const token = authHeader.split(' ')[1];
    try {
        jwt.verify(token, process.env.JWT_SECRET);
        next();
    } catch (err) {
        res.status(403).json({ success: false, error: 'Invalid token' });
    }
}

// --- API ENDPOINTS (NOW ALL USE /api/v1/) ---

app.post('/api/v1/auth/token', (req, res) => {
    const { api_key, client_name } = req.body;
    const VALID_API_KEY = process.env.TOKEN_API_KEY || 'VedaanCounter2027_SecureKey';

    if (!api_key || api_key !== VALID_API_KEY) {
        return res.status(401).json({ success: false, error: 'Invalid API key.' });
    }

    const payload = {
        client: client_name || 'Swagatham_VAMS_Dashboard',
        role: 'footfall_reader',
        issued_at: new Date().toISOString()
    };

    const token = jwt.sign(payload, process.env.JWT_SECRET, {
        expiresIn: process.env.JWT_EXPIRY || '8760h'
    });

    res.json({
        success: true,
        data: {
            token: token,
            token_type: 'Bearer',
            expires_in: process.env.JWT_EXPIRY || '8760h',
            client: payload.client
        }
    });
});




app.put('/api/v1/footfall', (req, res) => {
    const { direction, track_id, timestamp, bbox, camera_info } = req.body;
    const db = readDB();

    // ✅ ONLY update the raw totals. Do NOT touch occupancy here.
    if (direction === 'ENTER') {
        db.live_counts.total_entered += 1;
    } else if (direction === 'LEAVE') {
        db.live_counts.total_left += 1;
    }

    if (camera_info) {
        db.camera_info = { ...db.camera_info, ...camera_info, status: 'ACTIVE' };
    }

    const newEvent = { direction, track_id, timestamp, bbox };
    db.recent_events.unshift(newEvent);
    if (db.recent_events.length > 50) db.recent_events.pop();

    db.last_updated = new Date().toISOString();
    writeDB(db);
    
    res.json({ success: true, message: 'Database updated', counts: db.live_counts });
});




app.get('/api/v1/footfall', authenticateJWT, (req, res) => {
    const db = readDB();
    
    // ✅ CALCULATE OCCUPANCY ON THE FLY
    db.live_counts.current_occupancy = Math.max(0, db.live_counts.total_entered - db.live_counts.total_left);
    
    res.json({
        success: true,
        timestamp: new Date().toISOString(),
        data: db
    });
});


app.get('/api/v1/footfall/summary', authenticateJWT, (req, res) => {
    const db = readDB();
    
    // ✅ CALCULATE OCCUPANCY ON THE FLY
    const calculatedOccupancy = Math.max(0, db.live_counts.total_entered - db.live_counts.total_left);

    res.json({
        success: true,
        data: {
            entered: db.live_counts.total_entered,
            left: db.live_counts.total_left,
            occupancy: calculatedOccupancy, // ✅ Send the mathematically correct number
            live_head_count: db.live_counts.live_head_count || 0,
            camera_active: db.camera_info.status === 'ACTIVE',
            last_updated: db.last_updated
        }
    });
});


/**
 * POST /api/v1/footfall/reset
 * Resets all counts to zero.
 */
app.post('/api/v1/footfall/reset', (req, res) => {
    const resetData = {
        live_counts: { total_entered: 0, total_left: 0, current_occupancy: 0 },
        recent_events: [],
        camera_info: { status: 'INACTIVE', ip: 'N/A', line_x: 0 },
        last_updated: new Date().toISOString()
    };
    writeDB(resetData);
    console.log('🔄 Database counts reset to zero!');
    res.json({ success: true, message: 'Counts reset successfully' });
});



/**
 * PUT /api/v1/headcount
 * Receives the live head count from server.js (Throttled)
 */
app.put('/api/v1/headcount', (req, res) => {
    const { count } = req.body;
    const db = readDB();
    db.live_counts.live_head_count = count;
    writeDB(db);
    res.json({ success: true });
});





app.listen(PORT, () => {
    console.log(`🗄️ Database Service running on http://localhost:${PORT}`);
    console.log(`📁 Data is being saved to: ${DB_FILE}`);
    console.log(`🔑 Routes ready: /api/v1/auth/token, /api/v1/footfall`);
});