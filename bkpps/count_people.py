import cv2, time, threading, requests, json, sys, argparse
from datetime import datetime
from ultralytics import YOLO

parser = argparse.ArgumentParser()
parser.add_argument('--rtsp', required=True, help='Full RTSP URL')
parser.add_argument('--line_x', type=int, required=True, help='X coordinate of counting line')
parser.add_argument('--api', default='http://localhost:3000', help='Node API base URL')
parser.add_argument('--detect_only', action='store_true', help='Run once, detect objects, print JSON, exit')
args = parser.parse_args()

model = YOLO("yolov8n.pt")

# --- DETECT-ONLY MODE (for calibration) ---
if args.detect_only:
    cap = cv2.VideoCapture(args.rtsp, cv2.CAP_FFMPEG)
    cap.set(cv2.CAP_PROP_BUFFERSIZE, 1)
    
    # Skip first 5 frames (RTSP often returns blank/black frames initially)
    for _ in range(5):
        cap.read()
        time.sleep(0.1)
    
    ok, frame = cap.read()
    if not ok:
        print(json.dumps({"error": "Cannot read frame from camera. Check credentials and connection."}))
        sys.exit(1)
    
    # EXPANDED: Detect ALL common COCO objects (80 classes)
    # This includes: person, car, truck, bus, bench, potted plant, chair, couch, tv, laptop, 
    # bicycle, motorcycle, traffic light, fire hydrant, stop sign, parking meter, dog, cat, 
    # bird, horse, sheep, cow, elephant, bear, zebra, giraffe, backpack, umbrella, handbag, 
    # tie, suitcase, frisbee, skis, snowboard, sports ball, kite, baseball bat, baseball glove, 
    # skateboard, surfboard, tennis racket, bottle, wine glass, cup, fork, knife, spoon, bowl, 
    # banana, apple, sandwich, orange, broccoli, carrot, hot dog, pizza, donut, cake, chair, 
    # couch, potted plant, bed, dining table, toilet, tv, laptop, mouse, remote, keyboard, 
    # cell phone, microwave, oven, toaster, sink, refrigerator, book, clock, vase, scissors, 
    # teddy bear, hair drier, toothbrush
    res = model(frame, classes=list(range(80)), conf=0.15, imgsz=800, verbose=False)
    
    objects = []
    if res[0].boxes is not None:
        for box in res[0].boxes:
            x1, y1, x2, y2 = box.xyxy[0].cpu().numpy().astype(int)
            cls = int(box.cls[0].cpu().numpy())
            conf = float(box.conf[0].cpu().numpy())
            cx = int((x1 + x2) // 2)
            cy = int((y1 + y2) // 2)
            objects.append({
                "class_id": cls,
                "class_name": model.names[cls],
                "confidence": round(conf, 2),
                "bbox": [int(x1), int(y1), int(x2), int(y2)],
                "center_x": cx,
                "center_y": cy
            })
    
    # Convert frame to base64 for UI display
    _, buffer = cv2.imencode('.jpg', frame, [cv2.IMWRITE_JPEG_QUALITY, 80])
    import base64
    frame_b64 = base64.b64encode(buffer).decode('utf-8')
    
    print(json.dumps({"frame": frame_b64, "objects": objects, "width": frame.shape[1], "height": frame.shape[0]}))
    cap.release()
    sys.exit(0)

# --- NORMAL COUNTING MODE ---
RTSP = args.rtsp
API = args.api
LINE_X = args.line_x

class Cam:
    def __init__(self):
        self.cap = cv2.VideoCapture(RTSP, cv2.CAP_FFMPEG)
        self.cap.set(cv2.CAP_PROP_BUFFERSIZE, 1)
        self.ok, self.frame = self.cap.read()
        self.lock = threading.Lock()
        threading.Thread(target=self._run, daemon=True).start()
    def _run(self):
        while True:
            ok, f = self.cap.read()
            if ok:
                with self.lock: self.ok, self.frame = ok, f
    def get(self):
        with self.lock: return self.ok, self.frame.copy() if self.frame is not None else None

cam = Cam()
state = {}
enter, leave = 0, 0

def send_api(direction, tid, bbox):
    try:
        requests.post(f"{API}/api/count", json={
            "direction": direction, "track_id": tid,
            "timestamp": datetime.now().strftime("%Y-%m-%d %H:%M:%S"), "bbox": bbox
        }, timeout=1)
    except: pass

print(f"✅ Counting started | LINE_X={LINE_X} | RTSP={RTSP[:30]}...")

while True:
    ok, frame = cam.get()
    if not ok: time.sleep(0.05); continue

    res = model.track(frame, persist=True, tracker="bytetrack.yaml", classes=[0], conf=0.1, imgsz=640, verbose=False)
    boxes = []

    if res[0].boxes is not None and res[0].boxes.id is not None:
        for (x1, y1, x2, y2), tid in zip(res[0].boxes.xyxy.cpu().numpy().astype(int), res[0].boxes.id.cpu().numpy().astype(int)):
            x1, y1, x2, y2 = int(x1), int(y1), int(x2), int(y2)
            tid = int(tid)
            cx = (x1 + x2) // 2
            boxes.append({"id": tid, "x1": x1, "y1": y1, "x2": x2, "y2": y2})

            current_side = 'L' if cx < LINE_X else 'R'
            
            if tid not in state:
                state[tid] = current_side
            else:
                prev_side = state[tid]
                if prev_side == 'L' and current_side == 'R':
                    enter += 1; state[tid] = 'R'
                    print(f"🟢 ENTER! (ID {tid}) Total: {enter}")
                    threading.Thread(target=send_api, args=("ENTER", tid, [x1,y1,x2,y2])).start()
                elif prev_side == 'R' and current_side == 'L':
                    leave += 1; state[tid] = 'L'
                    print(f"🔴 LEAVE! (ID {tid}) Total: {leave}")
                    threading.Thread(target=send_api, args=("LEAVE", tid, [x1,y1,x2,y2])).start()

    try: requests.post(f"{API}/api/boxes", json={"boxes": boxes}, timeout=1)
    except: pass