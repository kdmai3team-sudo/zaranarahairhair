/* Salon game main loop:
   - webcam → MediaPipe Tasks Vision (face + hand)
   - face landmarks → head crown anchor
   - hair physics on Canvas2D
   - left-side tool rail (scissors / dryer / clipper)
   - hand-gesture interactions:
       - pointing index over a tool icon → pick it up
       - pinch (thumb+index) on bare hand → grab and lift hair
       - scissors pinch → cut at finger position
       - clipper near hair → continuous cut
       - dryer near hair → directional wind
*/

import { HairSystem } from './hair.js';
import { VisionTracker } from './tracker.js';

// ---------- DOM ----------
const video = document.getElementById('video');
const canvas = document.getElementById('canvas');
const ctx = canvas.getContext('2d');
const loading = document.getElementById('loading');
const loadingText = document.getElementById('loading-text');
const startBtn = document.getElementById('start-btn');
const hint = document.getElementById('hint');

// ---------- Canvas sizing ----------
let dpr = Math.min(window.devicePixelRatio || 1, 2);
let SW = window.innerWidth, SH = window.innerHeight;

function resize() {
  dpr = Math.min(window.devicePixelRatio || 1, 2);
  SW = window.innerWidth;
  SH = window.innerHeight;
  canvas.width = SW * dpr;
  canvas.height = SH * dpr;
  canvas.style.width = SW + 'px';
  canvas.style.height = SH + 'px';
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}
resize();
window.addEventListener('resize', () => { resize(); placeToolbox(); });

// ---------- Tools ----------
const TOOL_DEFS = [
  { id: 'scissors', src: 'assets/scissors.png',
    anchor: { x: 0.50, y: 0.58 },          // pivot of the scissors
    activeEndAngle: -Math.PI / 2,           // blades point up in source image
    activeOffset: 0.36,                     // where the blade tip is (fraction of size)
    label: '가위' },
  { id: 'dryer',    src: 'assets/dryer.png',
    anchor: { x: 0.54, y: 0.72 },          // handle grip
    activeEndAngle:  Math.PI,               // nozzle faces left in source
    activeOffset: 0.42,                     // nozzle distance from anchor
    label: '드라이기' },
  { id: 'clipper',  src: 'assets/clipper.png',
    anchor: { x: 0.50, y: 0.55 },          // body center
    activeEndAngle: -Math.PI / 2,           // blade points up
    activeOffset: 0.42,
    label: '이발기' },
];

const tools = TOOL_DEFS.map(def => ({
  ...def,
  image: null,
  loaded: false,
  rail: { x: 0, y: 0, size: 96 },           // position in toolbox rail
  hover: 0,                                 // 0..1 selection progress
  takenBy: null,                            // hand index that holds it, or null
}));

function placeToolbox() {
  const margin = 22;
  const size = Math.min(110, Math.max(76, SH * 0.13));
  const totalH = tools.length * size + (tools.length - 1) * 18;
  const startY = (SH - totalH) * 0.5;
  for (let i = 0; i < tools.length; i++) {
    tools[i].rail.size = size;
    tools[i].rail.x = margin + size / 2;
    tools[i].rail.y = startY + i * (size + 18) + size / 2;
  }
}
placeToolbox();

function loadTools() {
  return Promise.all(tools.map(t => new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => { t.image = img; t.loaded = true; res(); };
    img.onerror = rej;
    img.src = t.src;
  })));
}

// ---------- Head model (smoothed) ----------
const head = {
  cx: SW * 0.5, cy: SH * 0.34,
  width: SW * 0.32,
  height: SW * 0.42,
  angle: 0,
  detected: false,
  lostFrames: 0,
};

function defaultHead() {
  head.cx = SW * 0.5;
  head.cy = SH * 0.34;
  head.width = Math.min(SW, SH) * 0.34;
  head.height = head.width * 1.3;
  head.angle = 0;
}
defaultHead();
window.addEventListener('resize', defaultHead);

// ---------- Coordinate mapping (normalized → canvas px, object-fit:cover) ----------
function vidToCanvas(nx, ny) {
  const vw = video.videoWidth || 640;
  const vh = video.videoHeight || 480;
  const scale = Math.max(SW / vw, SH / vh);
  const dx = (SW - vw * scale) * 0.5;
  const dy = (SH - vh * scale) * 0.5;
  return { x: nx * vw * scale + dx, y: ny * vh * scale + dy };
}
function vidScalar(n) {
  const vw = video.videoWidth || 640;
  const vh = video.videoHeight || 480;
  return n * Math.max(SW / vw, SH / vh) * Math.max(vw, vh);
}

// ---------- Hair ----------
const hair = new HairSystem({ count: 350 });
hair.bindRoots(head);
for (const s of hair.strands) s.reset(s.points[0].x, s.points[0].y);

// ---------- Hand state ----------
/* Maintain stable hand records keyed by handedness so we don't lose tool
   ownership when MediaPipe reorders detections. */
const handState = {
  Left:  newHand('Left'),
  Right: newHand('Right'),
};

function newHand(handedness) {
  return {
    handedness,
    present: false,
    lostFrames: 999,
    pos: { x: SW / 2, y: SH / 2 },          // smoothed canvas position (index tip)
    prevPos: { x: SW / 2, y: SH / 2 },
    wrist: { x: SW / 2, y: SH / 2 + 60 },
    pinchPoint: { x: SW / 2, y: SH / 2 },
    direction: 0,                           // wrist→indexTip angle
    gesture: { pinch: false, pinchStrength: 0, point: false, open: false },
    pinchEdge: false,                       // rising edge of pinch this frame
    tool: null,                             // tool id currently held
    hoverToolId: null,                      // tool slot the index is currently over
    hoverProgress: 0,                       // 0..1 dwell time before picking
    pinchPrev: false,
    openMs: 0,                              // accumulated open-palm time
  };
}

// ---------- Render ----------
let lastTime = performance.now();
function frame(t) {
  const dt = Math.min(50, t - lastTime);
  lastTime = t;

  if (tracker.ready) tracker.detect(t);
  updateHead();
  updateHands(dt);

  // hair root binding + interactions
  hair.bindRoots(head);
  applyInteractions();
  windT += 0.012;
  const ambient = Math.sin(windT) * 0.18 + Math.sin(windT * 0.37) * 0.12;
  hair.update(ambient);

  draw();
  requestAnimationFrame(frame);
}

let windT = 0;

function updateHead() {
  if (!tracker.face) {
    head.lostFrames++;
    return;
  }
  const f = tracker.face;
  const c = vidToCanvas(f.cx, f.cy);
  // width / height in canvas px (face span is normalized; use vidScalar-like math)
  const r = vidToCanvas(f.landmarks[234].x, f.landmarks[234].y);
  const l = vidToCanvas(f.landmarks[454].x, f.landmarks[454].y);
  const fore = vidToCanvas(f.landmarks[10].x, f.landmarks[10].y);
  const chin = vidToCanvas(f.landmarks[152].x, f.landmarks[152].y);
  const widthPx = Math.hypot(l.x - r.x, l.y - r.y);
  const heightPx = Math.hypot(chin.x - fore.x, chin.y - fore.y);
  const anglePx = Math.atan2(l.y - r.y, l.x - r.x);

  const k = head.detected ? 0.32 : 1.0;
  head.cx += (c.x - head.cx) * k;
  head.cy += (c.y - head.cy) * k;
  head.width += (widthPx - head.width) * k;
  head.height += (heightPx - head.height) * k;
  head.angle += (anglePx - head.angle) * k;
  head.detected = true;
  head.lostFrames = 0;
}

function updateHands(dt) {
  // Mark all not-present
  for (const h of Object.values(handState)) {
    h.lostFrames++;
    h.pinchPrev = h.gesture.pinch;
  }

  for (const det of tracker.hands) {
    const slot = handState[det.handedness] || handState.Right;
    const tip = vidToCanvas(det.indexTip.x, det.indexTip.y);
    const wrist = vidToCanvas(det.wrist.x, det.wrist.y);
    const pinch = vidToCanvas(det.pinchPoint.x, det.pinchPoint.y);

    const k = slot.lostFrames > 4 ? 1.0 : 0.45;
    slot.prevPos.x = slot.pos.x;
    slot.prevPos.y = slot.pos.y;
    slot.pos.x += (tip.x - slot.pos.x) * k;
    slot.pos.y += (tip.y - slot.pos.y) * k;
    slot.wrist.x += (wrist.x - slot.wrist.x) * k;
    slot.wrist.y += (wrist.y - slot.wrist.y) * k;
    slot.pinchPoint.x += (pinch.x - slot.pinchPoint.x) * k;
    slot.pinchPoint.y += (pinch.y - slot.pinchPoint.y) * k;
    slot.direction = Math.atan2(slot.pos.y - slot.wrist.y, slot.pos.x - slot.wrist.x);
    slot.gesture = det.gesture;
    slot.present = true;
    slot.lostFrames = 0;

    slot.pinchEdge = !slot.pinchPrev && slot.gesture.pinch;
  }

  for (const h of Object.values(handState)) {
    if (h.lostFrames > 8) {
      h.present = false;
      h.tool = null;          // a hand that left returns its tool to the rail
      h.hoverProgress = 0;
      h.hoverToolId = null;
    }
  }

  // Open-palm release: hold an open hand to drop the carried tool back to its rail.
  for (const h of Object.values(handState)) {
    if (!h.present) continue;
    if (h.tool && h.gesture.open) {
      h.openMs += dt;
      if (h.openMs > 360) {
        h.tool = null;
        h.openMs = 0;
        h.hoverProgress = 0;
        h.hoverToolId = null;
      }
    } else {
      h.openMs = Math.max(0, h.openMs - dt * 1.4);
    }
  }

  // Tool selection by dwelling a pointing index over a tool icon.
  for (const h of Object.values(handState)) {
    if (!h.present) continue;
    const isPointing = h.gesture.point;

    // What tool slot is the fingertip over?
    let over = null;
    for (const t of tools) {
      const dx = h.pos.x - t.rail.x;
      const dy = h.pos.y - t.rail.y;
      if (dx * dx + dy * dy < (t.rail.size * 0.55) ** 2) {
        over = t;
        break;
      }
    }

    if (isPointing && over) {
      if (h.hoverToolId !== over.id) {
        h.hoverToolId = over.id;
        h.hoverProgress = 0;
      }
      h.hoverProgress = Math.min(1, h.hoverProgress + dt / 320);  // 320ms dwell
      if (h.hoverProgress >= 1 && h.tool !== over.id) {
        // If another hand had it, take it.
        for (const t of tools) {
          if (t.id === over.id) t.takenBy = h.handedness;
          if (t.takenBy === h.handedness && t.id !== over.id) {
            // shouldn't happen but be safe
          }
        }
        h.tool = over.id;
        // The previous holder of this tool keeps holding nothing.
        for (const other of Object.values(handState)) {
          if (other !== h && other.tool === over.id) other.tool = null;
        }
      }
    } else {
      h.hoverToolId = null;
      h.hoverProgress = Math.max(0, h.hoverProgress - dt / 220);
    }
  }

  // takenBy is set to whichever hand currently owns the tool.
  for (const t of tools) {
    let owner = null;
    for (const h of Object.values(handState)) {
      if (h.present && h.tool === t.id) { owner = h.handedness; break; }
    }
    t.takenBy = owner;
  }
}

function applyInteractions() {
  for (const h of Object.values(handState)) {
    if (!h.present) continue;

    const dirX = Math.cos(h.direction);
    const dirY = Math.sin(h.direction);

    if (!h.tool) {
      // Bare hand: pinch grabs and lifts hair near the pinch point
      if (h.gesture.pinch) {
        const radius = 65 + h.gesture.pinchStrength * 25;
        hair.pinch(h.pinchPoint.x, h.pinchPoint.y, radius, 0.55);
      }
    } else if (h.tool === 'scissors') {
      const t = tools.find(t => t.id === 'scissors');
      const size = h.size = toolSize(h);
      const reach = size * t.activeOffset;
      const tipX = h.pos.x + dirX * reach;
      const tipY = h.pos.y + dirY * reach;
      // Cut on a fresh pinch (rising edge) AND while continuing pinch by sweeping
      if (h.pinchEdge) {
        hair.cutAround(tipX, tipY, 26);
      } else if (h.gesture.pinch) {
        // Sweep cut: connect previous tip and current tip
        const pdx = h.pos.x - h.prevPos.x;
        const pdy = h.pos.y - h.prevPos.y;
        if (pdx * pdx + pdy * pdy > 4) {
          const prevTipX = h.prevPos.x + dirX * reach;
          const prevTipY = h.prevPos.y + dirY * reach;
          hair.cutLine({ x: prevTipX, y: prevTipY }, { x: tipX, y: tipY });
        }
      }
    } else if (h.tool === 'clipper') {
      const t = tools.find(t => t.id === 'clipper');
      const size = h.size = toolSize(h);
      const reach = size * t.activeOffset;
      const tipX = h.pos.x + dirX * reach;
      const tipY = h.pos.y + dirY * reach;
      // Clipper: continuous cut where the blade is, with sweep support
      const pdx = h.pos.x - h.prevPos.x;
      const pdy = h.pos.y - h.prevPos.y;
      const moving = pdx * pdx + pdy * pdy > 1;
      if (moving) {
        const prevTipX = h.prevPos.x + dirX * reach;
        const prevTipY = h.prevPos.y + dirY * reach;
        hair.cutLine({ x: prevTipX, y: prevTipY }, { x: tipX, y: tipY });
      }
      hair.cutAround(tipX, tipY, 22);
    } else if (h.tool === 'dryer') {
      const t = tools.find(t => t.id === 'dryer');
      const size = h.size = toolSize(h);
      const reach = size * t.activeOffset;
      const nozzleX = h.pos.x + dirX * reach;
      const nozzleY = h.pos.y + dirY * reach;
      hair.blow(nozzleX, nozzleY, dirX, dirY, 4.2, size * 1.6);
    }
  }
}

function toolSize(h) {
  // Pick a tool size relative to hand "span"
  const span = Math.max(60, Math.hypot(h.pos.x - h.wrist.x, h.pos.y - h.wrist.y));
  return Math.min(220, Math.max(120, span * 1.7));
}

// ---------- Drawing ----------
function draw() {
  ctx.clearRect(0, 0, SW, SH);

  // Subtle dark vignette so video reads softer
  drawVignette();

  // Soft scalp shadow under the hair mass
  if (head.detected) drawScalpShadow();

  hair.draw(ctx);

  drawToolRail();
  drawCarriedTools();
  drawHandCursors();

  if (!head.detected) drawNoFaceHint();
}

function drawVignette() {
  const g = ctx.createRadialGradient(SW * 0.5, SH * 0.45, SH * 0.2, SW * 0.5, SH * 0.5, SH * 0.7);
  g.addColorStop(0, 'rgba(0,0,0,0)');
  g.addColorStop(1, 'rgba(0,0,0,0.45)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, SW, SH);
}

function drawScalpShadow() {
  // Sit the shadow on the scalp / crown so it darkens the hair mass,
  // not the face. cy is in head-local coords (negative = up toward crown).
  const H = head.height || head.width * 1.3;
  const cy = -H * 0.40;
  ctx.save();
  ctx.translate(head.cx, head.cy);
  ctx.rotate(head.angle);
  const g = ctx.createRadialGradient(0, cy, head.width * 0.10,
                                     0, cy, H * 0.55);
  g.addColorStop(0, 'rgba(20, 14, 10, 0.55)');
  g.addColorStop(1, 'rgba(20, 14, 10, 0)');
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.ellipse(0, cy,
              head.width * 0.55, H * 0.42, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function drawToolRail() {
  for (const t of tools) {
    const inHand = t.takenBy !== null;
    const cx = t.rail.x, cy = t.rail.y, s = t.rail.size;
    // Slot background
    ctx.save();
    ctx.fillStyle = 'rgba(20, 18, 28, 0.55)';
    ctx.strokeStyle = inHand ? 'rgba(255, 255, 255, 0.10)' : 'rgba(255, 255, 255, 0.22)';
    ctx.lineWidth = 1.5;
    roundRect(ctx, cx - s / 2, cy - s / 2, s, s, 18);
    ctx.fill();
    ctx.stroke();

    // Hover dwell ring
    let dwell = 0;
    for (const h of Object.values(handState)) {
      if (h.hoverToolId === t.id) dwell = Math.max(dwell, h.hoverProgress);
    }
    if (dwell > 0.02) {
      ctx.beginPath();
      ctx.arc(cx, cy, s * 0.48, -Math.PI / 2, -Math.PI / 2 + dwell * Math.PI * 2);
      ctx.strokeStyle = 'rgba(255, 209, 220, 0.9)';
      ctx.lineWidth = 4;
      ctx.lineCap = 'round';
      ctx.stroke();
    }

    // Icon (hidden when carried)
    if (!inHand && t.image) {
      const ps = s * 0.78;
      ctx.globalAlpha = 1;
      ctx.drawImage(t.image, cx - ps / 2, cy - ps / 2, ps, ps);
    } else if (inHand) {
      ctx.globalAlpha = 0.25;
      const ps = s * 0.6;
      if (t.image) ctx.drawImage(t.image, cx - ps / 2, cy - ps / 2, ps, ps);
      ctx.globalAlpha = 1;
      ctx.fillStyle = 'rgba(255, 209, 220, 0.85)';
      ctx.font = '600 11px -apple-system, "Pretendard", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('사용 중', cx, cy + s * 0.42);
    }

    // Label
    ctx.globalAlpha = 0.85;
    ctx.fillStyle = '#fff';
    ctx.font = '600 11px -apple-system, "Pretendard", sans-serif';
    ctx.textAlign = 'center';
    if (!inHand) ctx.fillText(t.label, cx, cy + s * 0.42);
    ctx.restore();
  }
}

function drawCarriedTools() {
  for (const h of Object.values(handState)) {
    if (!h.present || !h.tool) continue;
    const t = tools.find(t => t.id === h.tool);
    if (!t || !t.image) continue;

    const size = toolSize(h);
    const rotation = h.direction - t.activeEndAngle;

    ctx.save();
    ctx.translate(h.pos.x, h.pos.y);
    ctx.rotate(rotation);
    // shadow
    ctx.shadowColor = 'rgba(0,0,0,0.5)';
    ctx.shadowBlur = 16;
    ctx.shadowOffsetY = 6;
    // Draw image with anchor at fingertip
    const ax = -t.anchor.x * size;
    const ay = -t.anchor.y * size;
    ctx.drawImage(t.image, ax, ay, size, size);
    ctx.restore();

    // Dryer wind cone visualization
    if (h.tool === 'dryer') {
      const dirX = Math.cos(h.direction), dirY = Math.sin(h.direction);
      const reach = size * t.activeOffset;
      const nozzleX = h.pos.x + dirX * reach;
      const nozzleY = h.pos.y + dirY * reach;
      drawWindCone(nozzleX, nozzleY, h.direction, size * 1.6);
    }
  }
}

function drawWindCone(x, y, angle, length) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  const g = ctx.createLinearGradient(0, 0, length, 0);
  g.addColorStop(0, 'rgba(220, 235, 255, 0.30)');
  g.addColorStop(1, 'rgba(220, 235, 255, 0)');
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.moveTo(0, -10);
  ctx.lineTo(length, -length * 0.5);
  ctx.lineTo(length, length * 0.5);
  ctx.lineTo(0, 10);
  ctx.closePath();
  ctx.fill();
  // gust lines
  ctx.strokeStyle = 'rgba(220, 235, 255, 0.4)';
  ctx.lineWidth = 1.5;
  ctx.lineCap = 'round';
  for (let i = 0; i < 6; i++) {
    const t = (windT * 60 + i * 14) % 60 / 60;  // 0..1
    const xx = t * length;
    const yy = Math.sin(i * 1.7) * length * 0.35 * (0.4 + t);
    ctx.globalAlpha = (1 - t) * 0.7;
    ctx.beginPath();
    ctx.moveTo(xx, yy - 3);
    ctx.lineTo(xx + 14, yy - 3);
    ctx.stroke();
  }
  ctx.restore();
}

function drawHandCursors() {
  for (const h of Object.values(handState)) {
    if (!h.present) continue;
    ctx.save();
    if (h.tool) {
      // Subtle dot at fingertip
      ctx.fillStyle = 'rgba(255, 255, 255, 0.7)';
      ctx.beginPath();
      ctx.arc(h.pos.x, h.pos.y, 5, 0, Math.PI * 2);
      ctx.fill();
    } else {
      // Bare-hand pinch indicator
      const r = 32 + h.gesture.pinchStrength * 18;
      ctx.strokeStyle = h.gesture.pinch
        ? 'rgba(255, 209, 220, 0.95)'
        : 'rgba(255, 255, 255, 0.5)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(h.pinchPoint.x, h.pinchPoint.y, r, 0, Math.PI * 2);
      ctx.stroke();
      // Tip dots
      ctx.fillStyle = 'rgba(255,255,255,0.85)';
      ctx.beginPath();
      ctx.arc(h.pos.x, h.pos.y, 4, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }
}

function drawNoFaceHint() {
  ctx.save();
  ctx.font = '600 14px -apple-system, "Pretendard", sans-serif';
  ctx.fillStyle = 'rgba(255,255,255,0.7)';
  ctx.textAlign = 'center';
  ctx.fillText('얼굴이 보이지 않아요. 카메라 앞에 서주세요.', SW * 0.5, SH * 0.5);
  ctx.restore();
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

// ---------- Reset button ----------
document.getElementById('reset-btn').addEventListener('click', () => {
  hair.resetAll(head);
  for (const h of Object.values(handState)) h.tool = null;
});

// ---------- Boot ----------
const tracker = new VisionTracker(video);

async function startCamera() {
  loadingText.textContent = '카메라 사용 권한을 허용해 주세요…';
  const stream = await navigator.mediaDevices.getUserMedia({
    video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'user' },
    audio: false,
  });
  video.srcObject = stream;
  await new Promise(res => {
    if (video.readyState >= 2) return res();
    video.addEventListener('loadeddata', res, { once: true });
  });
  await video.play();
}

async function boot() {
  try {
    await loadTools();
    loadingText.textContent = '얼굴·손 인식 모델을 불러오는 중…';
    await tracker.init();
    await startCamera();
    loading.classList.add('hidden');
    setTimeout(() => hint.classList.add('fade'), 7000);
    requestAnimationFrame(frame);
  } catch (err) {
    console.error(err);
    loadingText.innerHTML =
      '시작할 수 없어요. 카메라 권한과 인터넷 연결을 확인해 주세요.<br/>' +
      '<small style="opacity:.7">' + (err && err.message ? err.message : err) + '</small>';
    startBtn.hidden = false;
    startBtn.textContent = '다시 시도';
    startBtn.onclick = () => location.reload();
  }
}

window.addEventListener('load', boot);
