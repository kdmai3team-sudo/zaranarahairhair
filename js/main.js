/* Main game loop: webcam, MediaPipe Face Mesh, hair simulation, interaction. */
(function () {
  'use strict';

  const video = document.getElementById('video');
  const canvas = document.getElementById('canvas');
  const ctx = canvas.getContext('2d');
  const loading = document.getElementById('loading');
  const loadingText = document.getElementById('loading-text');
  const startBtn = document.getElementById('start-btn');
  const hint = document.getElementById('hint');

  // ---------- Canvas sizing ----------
  let dpr = Math.min(window.devicePixelRatio || 1, 2);

  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = window.innerWidth;
    const h = window.innerHeight;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    canvas.style.width = w + 'px';
    canvas.style.height = h + 'px';
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  resize();
  window.addEventListener('resize', resize);

  // ---------- Hair setup ----------
  const NUM_STRANDS = 90;
  const strands = [];

  // A palette of dark hair tones with slight variation for depth.
  function strandColors(i) {
    const tones = [
      ['rgba(20, 14, 10, 0.95)', 'rgba(120, 88, 64, 0.32)'],
      ['rgba(30, 22, 16, 0.92)', 'rgba(140, 100, 75, 0.30)'],
      ['rgba(15, 10, 8,  0.95)', 'rgba(100, 72, 55, 0.28)'],
      ['rgba(40, 28, 20, 0.90)', 'rgba(155, 115, 85, 0.32)'],
    ];
    return tones[i % tones.length];
  }

  function buildStrands() {
    strands.length = 0;
    for (let i = 0; i < NUM_STRANDS; i++) {
      const [color, highlight] = strandColors(i);
      strands.push(new HairStrand(0, 0, {
        segments: 30 + Math.floor(Math.random() * 6),
        segLen: 8 + Math.random() * 2,
        thickness: 1.2 + Math.random() * 1.2,
        color,
        highlight,
      }));
    }
  }
  buildStrands();

  // Each strand has a "scalp slot" – a position along an arc on the head.
  // We compute world-space root positions every frame from the face landmarks.
  // slot range -1..1 (left to right across the scalp)
  const slots = strands.map((_, i) => {
    return -1 + (2 * i) / (NUM_STRANDS - 1) + (Math.random() - 0.5) * 0.02;
  });

  // ---------- Face tracking ----------
  // Default head pose if no face is detected — strands hang from a virtual
  // "wig stand" centered in the upper part of the screen.
  const head = {
    cx: 0, cy: 0,
    width: 240,
    angle: 0,           // tilt in radians
    detected: false,
    smooth: 0,          // detection smoothing
  };

  function defaultHead() {
    head.cx = window.innerWidth * 0.5;
    head.cy = window.innerHeight * 0.32;
    head.width = Math.min(window.innerWidth, window.innerHeight) * 0.32;
    head.angle = 0;
  }
  defaultHead();
  window.addEventListener('resize', defaultHead);

  // Map MediaPipe normalized landmark (0..1, in mirrored video) to canvas px.
  // Video is rendered with `transform: scaleX(-1)` so we mirror x as well.
  function landmarkToCanvas(lm) {
    const w = window.innerWidth;
    const h = window.innerHeight;
    // Match object-fit: cover scaling between video aspect and screen.
    const vw = video.videoWidth || 640;
    const vh = video.videoHeight || 480;
    const scale = Math.max(w / vw, h / vh);
    const dx = (w - vw * scale) * 0.5;
    const dy = (h - vh * scale) * 0.5;
    // Mirror x:
    const x = (1 - lm.x) * vw * scale + dx;
    const y = lm.y * vh * scale + dy;
    return { x, y };
  }

  function updateHeadFromLandmarks(landmarks) {
    // 10 = forehead top center, 152 = chin, 234/454 = right/left ear-ish
    const fore = landmarkToCanvas(landmarks[10]);
    const chin = landmarkToCanvas(landmarks[152]);
    const right = landmarkToCanvas(landmarks[234]);
    const left = landmarkToCanvas(landmarks[454]);

    const cx = (right.x + left.x) * 0.5;
    const cy = (fore.y + chin.y) * 0.5;
    const width = Math.hypot(left.x - right.x, left.y - right.y);
    const angle = Math.atan2(left.y - right.y, left.x - right.x);

    // Smooth toward the new pose.
    const k = 0.35;
    head.cx += (cx - head.cx) * k;
    head.cy += (cy - head.cy) * k;
    head.width += (width - head.width) * k;
    head.angle += (angle - head.angle) * k;
    head.detected = true;
    head.smooth = Math.min(1, head.smooth + 0.05);
  }

  // ---------- Compute strand root for a given slot ----------
  // The scalp arc sits on top of the head, parameterized by slot in [-1,1].
  function rootForSlot(slot) {
    // Arc spans from one temple to the other across the top of the head.
    const arcAngle = slot * (Math.PI * 0.55); // -100°..+100°
    // local (x,y) before tilt: x = horizontal offset, y = vertical (up is -)
    const r = head.width * 0.52;
    const lx = Math.sin(arcAngle) * r;
    const ly = -Math.cos(arcAngle) * r * 0.85; // slightly flatter dome
    // Apply head tilt
    const cosA = Math.cos(head.angle);
    const sinA = Math.sin(head.angle);
    const x = head.cx + lx * cosA - ly * sinA;
    const y = head.cy + lx * sinA + ly * cosA;
    return { x, y };
  }

  // ---------- Interaction ----------
  let tool = 'hand';
  const buttons = document.querySelectorAll('.tool');
  buttons.forEach(b => {
    b.addEventListener('click', () => {
      const t = b.dataset.tool;
      if (t === 'reset') {
        for (let i = 0; i < strands.length; i++) {
          const r = rootForSlot(slots[i]);
          strands[i].reset(r.x, r.y);
        }
        return;
      }
      tool = t;
      buttons.forEach(x => x.classList.toggle('active', x === b));
      canvas.classList.remove('tool-scissors', 'tool-perm');
      if (t === 'scissors') canvas.classList.add('tool-scissors');
      else if (t === 'perm') canvas.classList.add('tool-perm');
      hint.classList.add('fade');
    });
  });

  // Pointer state for grab/cut/perm.
  const pointer = {
    active: false,
    x: 0, y: 0,
    px: 0, py: 0,
    grabRadius: 70,
    grabbed: [],   // {strand, index, offsetX, offsetY}
  };

  function pointerPos(e) {
    const rect = canvas.getBoundingClientRect();
    const t = e.touches ? e.touches[0] : e;
    return { x: t.clientX - rect.left, y: t.clientY - rect.top };
  }

  function onDown(e) {
    e.preventDefault();
    const { x, y } = pointerPos(e);
    pointer.active = true;
    pointer.x = pointer.px = x;
    pointer.y = pointer.py = y;
    canvas.classList.add('grabbing');

    if (tool === 'hand') {
      pointer.grabbed = [];
      for (const s of strands) {
        for (let i = 1; i < s.alive; i++) {
          const p = s.points[i];
          const dx = p.x - x;
          const dy = p.y - y;
          if (dx * dx + dy * dy < pointer.grabRadius * pointer.grabRadius) {
            pointer.grabbed.push({
              strand: s, index: i,
              ox: p.x - x, oy: p.y - y,
              w: 1 - Math.sqrt(dx * dx + dy * dy) / pointer.grabRadius,
            });
          }
        }
      }
    } else if (tool === 'scissors') {
      cutAt(x, y);
    } else if (tool === 'perm') {
      permAt(x, y);
    }
    hint.classList.add('fade');
  }

  function onMove(e) {
    if (!pointer.active) return;
    e.preventDefault();
    const { x, y } = pointerPos(e);
    pointer.px = pointer.x;
    pointer.py = pointer.y;
    pointer.x = x;
    pointer.y = y;

    if (tool === 'scissors') cutSegment(pointer.px, pointer.py, x, y);
    else if (tool === 'perm') permAt(x, y);
  }

  function onUp() {
    pointer.active = false;
    pointer.grabbed = [];
    canvas.classList.remove('grabbing');
  }

  canvas.addEventListener('mousedown', onDown);
  canvas.addEventListener('mousemove', onMove);
  window.addEventListener('mouseup', onUp);
  canvas.addEventListener('touchstart', onDown, { passive: false });
  canvas.addEventListener('touchmove', onMove, { passive: false });
  window.addEventListener('touchend', onUp);

  function applyGrab() {
    if (!pointer.active || tool !== 'hand') return;
    for (const g of pointer.grabbed) {
      if (g.index >= g.strand.alive) continue;
      const p = g.strand.points[g.index];
      const tx = pointer.x + g.ox;
      const ty = pointer.y + g.oy;
      // Pull weighted toward the target so multiple grabbed points
      // give a soft, hand-like feel rather than rigid dragging.
      p.x += (tx - p.x) * 0.6 * g.w;
      p.y += (ty - p.y) * 0.6 * g.w;
    }
  }

  function cutAt(x, y) {
    const r = 22;
    for (const s of strands) {
      for (let i = 1; i < s.alive; i++) {
        const p = s.points[i];
        const dx = p.x - x;
        const dy = p.y - y;
        if (dx * dx + dy * dy < r * r) {
          s.cutAt(i);
          break;
        }
      }
    }
  }

  // Segment-based cut: detect strand crossings between two pointer samples,
  // so quick scissor swipes cleanly slice anything they cross.
  function cutSegment(x1, y1, x2, y2) {
    for (const s of strands) {
      for (let i = 1; i < s.alive; i++) {
        const a = s.points[i - 1];
        const b = s.points[i];
        if (segmentsIntersect(x1, y1, x2, y2, a.x, a.y, b.x, b.y)) {
          s.cutAt(i);
          break;
        }
      }
    }
  }

  function segmentsIntersect(ax, ay, bx, by, cx, cy, dx, dy) {
    const d = (bx - ax) * (dy - cy) - (by - ay) * (dx - cx);
    if (Math.abs(d) < 1e-6) return false;
    const t = ((cx - ax) * (dy - cy) - (cy - ay) * (dx - cx)) / d;
    const u = ((cx - ax) * (by - ay) - (cy - ay) * (bx - ax)) / d;
    return t >= 0 && t <= 1 && u >= 0 && u <= 1;
  }

  function permAt(x, y) {
    const r = 90;
    for (const s of strands) {
      // Closest point on strand to (x,y)
      let nearest = Infinity;
      for (let i = 1; i < s.alive; i++) {
        const p = s.points[i];
        const dx = p.x - x;
        const dy = p.y - y;
        const d2 = dx * dx + dy * dy;
        if (d2 < nearest) nearest = d2;
      }
      if (nearest < r * r) {
        s.permBy(0.04);
      }
    }
  }

  // ---------- Render ----------
  let windT = 0;
  function render() {
    // For each strand, snap root to current scalp position.
    for (let i = 0; i < strands.length; i++) {
      const r = rootForSlot(slots[i]);
      strands[i].setRoot(r.x, r.y);
    }

    // Wind: gentle, time-varying
    windT += 0.012;
    const wind = Math.sin(windT) * 0.18 + Math.sin(windT * 0.37) * 0.12;

    applyGrab();

    for (const s of strands) s.update(1 / 60, wind);

    // Draw
    ctx.clearRect(0, 0, canvas.width / dpr, canvas.height / dpr);

    // Soft shadow under the hair mass for grounding.
    drawScalpShadow();

    for (const s of strands) s.draw(ctx);

    drawCursor();

    requestAnimationFrame(render);
  }

  function drawScalpShadow() {
    // Subtle dome behind strands suggesting hair volume on top of the scalp.
    const g = ctx.createRadialGradient(
      head.cx, head.cy - head.width * 0.05, head.width * 0.1,
      head.cx, head.cy, head.width * 0.7
    );
    g.addColorStop(0, 'rgba(20, 14, 10, 0.65)');
    g.addColorStop(1, 'rgba(20, 14, 10, 0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.ellipse(head.cx, head.cy - head.width * 0.05,
                head.width * 0.55, head.width * 0.4,
                head.angle, 0, Math.PI * 2);
    ctx.fill();
  }

  function drawCursor() {
    if (!pointer.active) return;
    ctx.save();
    if (tool === 'hand') {
      ctx.strokeStyle = 'rgba(255,255,255,0.55)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(pointer.x, pointer.y, pointer.grabRadius, 0, Math.PI * 2);
      ctx.stroke();
    } else if (tool === 'scissors') {
      ctx.strokeStyle = 'rgba(255, 120, 120, 0.85)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(pointer.px, pointer.py);
      ctx.lineTo(pointer.x, pointer.y);
      ctx.stroke();
    } else if (tool === 'perm') {
      ctx.strokeStyle = 'rgba(216, 163, 255, 0.7)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(pointer.x, pointer.y, 90, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
  }

  // ---------- Boot: camera + face mesh ----------
  async function boot() {
    if (typeof FaceMesh === 'undefined' || typeof Camera === 'undefined') {
      loadingText.textContent =
        '얼굴 인식 라이브러리를 불러오지 못했어요. 인터넷 연결을 확인해 주세요.';
      // Continue without face tracking.
      finish();
      return;
    }

    try {
      const faceMesh = new FaceMesh({
        locateFile: (file) => `https://cdn.jsdelivr.net/npm/@mediapipe/face_mesh/${file}`,
      });
      faceMesh.setOptions({
        maxNumFaces: 1,
        refineLandmarks: false,
        minDetectionConfidence: 0.5,
        minTrackingConfidence: 0.5,
      });
      faceMesh.onResults((results) => {
        if (results.multiFaceLandmarks && results.multiFaceLandmarks.length > 0) {
          updateHeadFromLandmarks(results.multiFaceLandmarks[0]);
        } else {
          head.smooth = Math.max(0, head.smooth - 0.02);
        }
      });

      const camera = new Camera(video, {
        onFrame: async () => {
          if (video.readyState >= 2) await faceMesh.send({ image: video });
        },
        width: 640,
        height: 480,
      });

      loadingText.textContent = '카메라 사용 권한을 허용해 주세요.';
      await camera.start();
      finish();
    } catch (err) {
      console.error(err);
      loadingText.innerHTML =
        '카메라를 사용할 수 없어요.<br/>권한을 허용한 뒤 새로고침하거나, 카메라 없이 진행해 주세요.';
      startBtn.hidden = false;
      startBtn.textContent = '카메라 없이 시작';
      startBtn.onclick = () => finish();
    }
  }

  function finish() {
    loading.style.display = 'none';
    requestAnimationFrame(render);
    setTimeout(() => hint.classList.add('fade'), 5000);
  }

  // Wait for a tiny tick so layout is settled before booting.
  window.addEventListener('load', boot);
})();
