const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const Stream = require('node-rtsp-stream');
const path = require('path');
const { spawn } = require('child_process');

const app = express();
app.use(express.json({ limit: '50mb' }));
const server = http.createServer(app);
const io = new Server(server);

const MockDB = { events: [], enter: 0, leave: 0 };
app.use(express.static(path.join(__dirname, '.')));

let activeStream = null;
let pythonProcess = null;
let currentConfig = null;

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
  if (activeStream) {
    try { activeStream.stop(); } catch(e) {}
    activeStream = null;
  }
  if (pythonProcess) {
    try { pythonProcess.kill('SIGTERM'); } catch(e) {}
    pythonProcess = null;
  }
  MockDB.events = []; MockDB.enter = 0; MockDB.leave = 0;
  io.emit('totals', { enter: 0, leave: 0 });
  io.emit('count_reset');
}

// --- SETUP API: Test camera + detect objects ---
app.post('/api/setup/detect', (req, res) => {
  const cfg = req.body;
  const rtsp = buildRtspUrl(cfg);
  
  const proc = spawn('python', [
    'count_people.py',
    '--rtsp', rtsp,
    '--line_x', '0',
    '--detect_only'
  ], { timeout: 20000 });

  let output = '';
  let errorOutput = '';
  proc.stdout.on('data', d => output += d.toString());
  proc.stderr.on('data', d => { errorOutput += d.toString(); console.error('[detect stderr]', d.toString()); });
  
  proc.on('close', code => {
    if (code !== 0) {
      return res.status(500).json({ error: `Detection failed (code ${code}). ${errorOutput}` });
    }
    try {
      const result = JSON.parse(output.trim());
      res.json(result);
    } catch(e) {
      res.status(500).json({ error: 'Invalid detection output: ' + output.substring(0, 200) });
    }
  });
  
  proc.on('error', err => res.status(500).json({ error: err.message }));
});

// --- SETUP API: Start counting ---
app.post('/api/setup/start', (req, res) => {
  const { camera, line_x } = req.body;
  if (!camera || !line_x) return res.status(400).json({ error: 'Missing config' });

  stopAll();

  const rtsp = buildRtspUrl(camera);
  currentConfig = { camera, line_x: parseInt(line_x), rtsp };

  activeStream = new Stream({
    name: 'configurable_cam',
    streamUrl: rtsp,
    wsPort: 9999,
    ffmpegOptions: {
      '-stats': '', '-r': 25, '-f': 'mpegts',
      '-codec:v': 'mpeg1video', '-b:v': '1500k', '-pix_fmt': 'yuv420p',
      '-codec:a': 'mp2', '-b:a': '128k', '-ar': '44100'
    }
  });

     // Smart spawn: uses worker.exe if packaged, otherwise uses python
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

// --- SETUP API: Stop counting ---
app.post('/api/setup/stop', (req, res) => {
  stopAll();
  res.json({ ok: true, message: 'Stopped' });
});

// --- COUNTING APIs ---
io.on('connection', (socket) => {
  socket.emit('init', { enter: MockDB.enter, leave: MockDB.leave, events: MockDB.events.slice(-20) });
  socket.emit('config', currentConfig);
});

app.post('/api/count', (req, res) => {
  const { direction, track_id, timestamp, bbox } = req.body;
  const ev = { direction, track_id, timestamp, bbox };
  MockDB.events.push(ev);
  if (MockDB.events.length > 500) MockDB.events.shift();
  if (direction === 'ENTER') MockDB.enter++; else MockDB.leave++;
  io.emit('count_event', ev);
  io.emit('totals', { enter: MockDB.enter, leave: MockDB.leave });
  res.json({ ok: true });
});

app.post('/api/boxes', (req, res) => {
  io.emit('boxes', req.body.boxes || []);
  res.json({ ok: true });
});

server.listen(3000, () => console.log('🌐 Running on http://localhost:3000'));