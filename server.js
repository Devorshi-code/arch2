// server.js - FINAL LOCAL COUNTS FIX
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const Stream = require('node-rtsp-stream');
const path = require('path');
const { spawn } = require('child_process');
const cors = require('cors');
const helmet = require('helmet');
require('dotenv').config();

const app = express();
app.use(express.json({ limit: '50mb' }));
const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: process.env.ALLOWED_ORIGINS 
      ? process.env.ALLOWED_ORIGINS.split(',').map(s => s.trim()) 
      : ['*'],
    credentials: true
  }
});

// --- SECURITY MIDDLEWARE ---
app.use(helmet({ contentSecurityPolicy: false, crossOriginEmbedderPolicy: false }));
app.use(cors({
  origin: process.env.ALLOWED_ORIGINS 
    ? process.env.ALLOWED_ORIGINS.split(',').map(s => s.trim()) 
    : ['*'],
  credentials: true
}));

app.use(express.static(path.join(__dirname, '.')));

let activeStream = null;
let pythonProcess = null;
let currentConfig = null;

// --- LOCAL COUNTS FOR LOCAL UI (localhost:3000) ---
let localCounts = { enter: 0, leave: 0 };

// --- HELPER FUNCTIONS ---
function buildRtspUrl(cfg) {
  const user = encodeURIComponent(cfg.username || 'admin');
  const pass = encodeURIComponent(cfg.password || '');
  const ip = cfg.ip;
  const port = cfg.port || 554;
  const channel = cfg.channel || 1;
  const subtype = cfg.subtype !== undefined ? cfg.subtype : 1;
  return `rtsp://${user}:${pass}@${ip}:${port}/cam/realmonitor?channel=${channel}&subtype=${subtype}`;
}

function stopAll() {
  if (activeStream) { try { activeStream.stop(); } catch(e) {} activeStream = null; }
  if (pythonProcess) { try { pythonProcess.kill('SIGTERM'); } catch(e) {} pythonProcess = null; }
  currentConfig = null;
  localCounts = { enter: 0, leave: 0 }; // Reset local counts when stopped
  io.emit('count_reset');
}

// --- SETUP APIs ---
app.post('/api/setup/detect', (req, res) => {
  const cfg = req.body;
  const rtsp = buildRtspUrl(cfg);
  
  const proc = spawn('python', ['count_people.py', '--rtsp', rtsp, '--line_x', '0', '--detect_only'], { timeout: 20000 });
  let output = '';
  let errorOutput = '';
  proc.stdout.on('data', d => output += d.toString());
  proc.stderr.on('data', d => { errorOutput += d.toString(); console.error('[detect stderr]', d.toString()); });
  
  proc.on('close', code => {
    if (code !== 0) return res.status(500).json({ error: `Detection failed (code ${code}). ${errorOutput}` });
    try { res.json(JSON.parse(output.trim())); } 
    catch(e) { res.status(500).json({ error: 'Invalid detection output: ' + output.substring(0, 200) }); }
  });
  proc.on('error', err => res.status(500).json({ error: err.message }));
});

app.post('/api/setup/start', (req, res) => {
  const { camera, line_x } = req.body;
  if (!camera || !line_x) return res.status(400).json({ error: 'Missing config' });

  stopAll();
  const rtsp = buildRtspUrl(camera);
  currentConfig = { camera, line_x: parseInt(line_x), rtsp };

  activeStream = new Stream({
    name: 'configurable_cam', streamUrl: rtsp, wsPort: 9999,
    ffmpegOptions: { '-stats': '', '-r': 25, '-f': 'mpegts', '-codec:v': 'mpeg1video', '-b:v': '1500k', '-pix_fmt': 'yuv420p', '-codec:a': 'mp2', '-b:a': '128k', '-ar': '44100' }
  });

  const isPackaged = process.pkg !== undefined;
  const pyCmd = isPackaged ? 'worker.exe' : 'python';
  const pyArgs = isPackaged ? [] : ['count_people.py'];
  pyArgs.push('--rtsp', rtsp, '--line_x', String(line_x), '--api', 'http://localhost:3000');
  
  pythonProcess = spawn(pyCmd, pyArgs);
  pythonProcess.stdout.on('data', d => process.stdout.write(`[PY] ${d}`));
  pythonProcess.stderr.on('data', d => process.stderr.write(`[PY ERR] ${d}`));
  pythonProcess.on('close', code => {
    console.log(`[PY] Process exited with code ${code}`);
    io.emit('worker_stopped');
  });

  res.json({ ok: true, message: 'Counting started', config: currentConfig });
});

app.post('/api/setup/stop', (req, res) => {
  stopAll();
  res.json({ ok: true, message: 'Stopped' });
});

// --- COUNTING API (Local counts + DB sync) ---
app.post('/api/count', async (req, res) => {
  const { direction, track_id, timestamp, bbox } = req.body;
  
  // 1. Update LOCAL counts immediately for the local UI (localhost:3000)
  if (direction === 'ENTER') localCounts.enter++;
  else if (direction === 'LEAVE') localCounts.leave++;
  
  // 2. Emit to local UI instantly
  io.emit('count_event', { direction, track_id, timestamp, bbox });
  io.emit('totals', { enter: localCounts.enter, leave: localCounts.leave });
  
  // 3. Sync to Database Service in the background (fire and forget)
  fetch('http://localhost:3001/api/v1/footfall', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      direction, track_id, timestamp, bbox,
      camera_info: currentConfig ? { ip: currentConfig.camera.ip, line_x: currentConfig.line_x } : null
    })
  }).catch(err => console.error('DB Sync failed:', err.message));
  
  res.json({ ok: true });
});






// --- BOUNDING BOXES & LIVE HEAD COUNT ---
let lastHeadCount = -1;
let headCountTimer = null;

app.post('/api/boxes', (req, res) => {
  const boxes = req.body.boxes || [];
  
  // 🎯 THE MAGIC NUMBER: Total people currently visible in the frame
  const currentHeadCount = boxes.length; 

  // 1. Instant update for Local UI (localhost:3000) via WebSockets
  io.emit('boxes', boxes);
  io.emit('live_head_count', currentHeadCount);

  // 2. Throttled update for Remote DB (Swagatham) to prevent database spam
  // We only update the DB if the count changes, and at most once per second.
  if (currentHeadCount !== lastHeadCount) {
      lastHeadCount = currentHeadCount;
      
      clearTimeout(headCountTimer);
      headCountTimer = setTimeout(() => {
          fetch('http://localhost:3001/api/v1/headcount', {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ count: currentHeadCount })
          }).catch(err => console.error('DB Headcount sync failed:', err));
      }, 1000); // Updates the DB at most once every 1000ms (1 second)
  }

  res.json({ ok: true });
});








// --- HEALTH CHECK ---
app.get('/api/health', (req, res) => {
  res.json({
    status: 'OK',
    timestamp: new Date().toISOString(),
    service: 'Vedaan People Counter API',
    version: '2.1.0 (Local Counts Restored)',
    camera_active: currentConfig !== null,
    uptime: process.uptime()
  });
});

// --- SOCKET.IO CONNECTION ---
io.on('connection', (socket) => {
  // Send local counts immediately to the local UI
  socket.emit('init', { enter: localCounts.enter, leave: localCounts.leave, events: [] });
  socket.emit('config', currentConfig);
});

// --- START SERVER ---
const PORT = process.env.API_PORT || 3000;
server.listen(PORT, () => {
  console.log('🌐 Vedaan People Counter running on http://localhost:' + PORT);
  console.log('🗄️  Database sync enabled on Port 3001');
});