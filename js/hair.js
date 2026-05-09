/* Verlet hair physics: long, soft, swaying strands.
   Supports gentle ambient wind, focused dryer-wind from a point,
   and cutting strands at a given segment. */

const GRAVITY = 0.46;
const DAMPING = 0.985;
const CONSTRAINT_ITERS = 7;
const BEND = 0.20;
const MAX_DISP = 14;

class Point {
  constructor(x, y) {
    this.x = x; this.y = y;
    this.px = x; this.py = y;
    this.pinned = false;
  }
}

class HairStrand {
  constructor(opts) {
    this.segments = opts.segments;
    this.segLen = opts.segLen;
    this.thickness = opts.thickness;
    this.color = opts.color;
    this.highlight = opts.highlight;
    this.phase = Math.random() * Math.PI * 2;
    this.alive = this.segments;
    this.points = [];
    for (let i = 0; i < this.segments; i++) {
      this.points.push(new Point(0, i * this.segLen));
    }
    this.points[0].pinned = true;
  }

  setRoot(x, y) {
    const r = this.points[0];
    r.x = x; r.y = y; r.px = x; r.py = y;
  }

  applyWind(sx, sy, dx, dy, strength, radius) {
    const r2 = radius * radius;
    for (let i = 1; i < this.alive; i++) {
      const p = this.points[i];
      const ex = p.x - sx;
      const ey = p.y - sy;
      const d2 = ex * ex + ey * ey;
      if (d2 > r2) continue;
      const f = 1 - Math.sqrt(d2) / radius;
      const depth = i / this.alive;
      const k = strength * f * f * (0.4 + depth * 0.95);
      // turbulence so the gust doesn't look perfectly uniform
      const t = Math.sin(this.phase + i * 0.27) * 0.3;
      p.x += dx * k + (-dy) * k * t;
      p.y += dy * k + ( dx) * k * t;
    }
  }

  pinch(tx, ty, radius, strength) {
    let best = -1, bestD2 = radius * radius;
    for (let i = 2; i < this.alive; i++) {
      const p = this.points[i];
      const ex = p.x - tx, ey = p.y - ty;
      const d2 = ex * ex + ey * ey;
      if (d2 < bestD2) { bestD2 = d2; best = i; }
    }
    if (best < 0) return -1;
    const p = this.points[best];
    p.x += (tx - p.x) * strength;
    p.y += (ty - p.y) * strength;
    return best;
  }

  cutAt(index) {
    if (index <= 1 || index >= this.alive) return false;
    this.alive = index;
    return true;
  }

  update(ambientWind) {
    const len = this.alive;
    for (let i = 1; i < len; i++) {
      const p = this.points[i];
      let vx = (p.x - p.px) * DAMPING;
      let vy = (p.y - p.py) * DAMPING;
      if (vx >  MAX_DISP) vx =  MAX_DISP;
      else if (vx < -MAX_DISP) vx = -MAX_DISP;
      if (vy >  MAX_DISP) vy =  MAX_DISP;
      else if (vy < -MAX_DISP) vy = -MAX_DISP;
      p.px = p.x; p.py = p.y;
      p.x += vx;
      p.y += vy + GRAVITY;
      const depth = i / len;
      const breeze = ambientWind * Math.sin(this.phase + i * 0.16) * (0.35 + depth * 0.85);
      p.x += breeze;
    }

    for (let it = 0; it < CONSTRAINT_ITERS; it++) {
      for (let i = 0; i < len - 1; i++) {
        const a = this.points[i];
        const b = this.points[i + 1];
        let dx = b.x - a.x;
        let dy = b.y - a.y;
        const d = Math.sqrt(dx * dx + dy * dy) || 0.0001;
        const diff = (this.segLen - d) / d;
        const ox = dx * 0.5 * diff;
        const oy = dy * 0.5 * diff;
        if (a.pinned) {
          b.x += ox * 2; b.y += oy * 2;
        } else {
          a.x -= ox; a.y -= oy;
          b.x += ox; b.y += oy;
        }
      }
      for (let i = 1; i < len - 1; i++) {
        const a = this.points[i - 1];
        const b = this.points[i];
        const c = this.points[i + 1];
        const mx = (a.x + c.x) * 0.5;
        const my = (a.y + c.y) * 0.5;
        b.x += (mx - b.x) * BEND;
        b.y += (my - b.y) * BEND;
      }
    }
  }

  draw(ctx) {
    const len = this.alive;
    if (len < 2) return;
    ctx.beginPath();
    ctx.moveTo(this.points[0].x, this.points[0].y);
    for (let i = 1; i < len - 1; i++) {
      const p = this.points[i];
      const n = this.points[i + 1];
      const cx = (p.x + n.x) * 0.5;
      const cy = (p.y + n.y) * 0.5;
      ctx.quadraticCurveTo(p.x, p.y, cx, cy);
    }
    const last = this.points[len - 1];
    ctx.lineTo(last.x, last.y);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = this.color;
    ctx.lineWidth = this.thickness;
    ctx.stroke();
    ctx.strokeStyle = this.highlight;
    ctx.lineWidth = this.thickness * 0.4;
    ctx.stroke();
  }

  reset(rootX, rootY) {
    this.alive = this.segments;
    for (let i = 0; i < this.segments; i++) {
      const p = this.points[i];
      p.x = rootX + (Math.random() - 0.5) * 0.4;
      p.y = rootY + i * this.segLen;
      p.px = p.x; p.py = p.y;
    }
  }
}

export class HairSystem {
  constructor(opts = {}) {
    this.count = opts.count || 180;
    this.strands = [];
    this.slots = [];
    const tones = opts.tones || [
      ['rgba(20, 14, 10, 0.96)', 'rgba(120, 88, 64, 0.30)'],
      ['rgba(32, 22, 16, 0.92)', 'rgba(150, 108, 80, 0.28)'],
      ['rgba(12, 8,  6,  0.96)', 'rgba(95,  68, 52, 0.26)'],
      ['rgba(45, 30, 22, 0.90)', 'rgba(165, 120, 90, 0.30)'],
    ];
    for (let i = 0; i < this.count; i++) {
      const [color, highlight] = tones[i % tones.length];
      this.strands.push(new HairStrand({
        segments: 42 + ((i * 7) % 8),               // 42..49 segments → very long
        segLen: 8.5 + ((i * 13) % 17) * 0.10,       // ~8.5..10.1 px
        thickness: 1.3 + ((i * 11) % 23) * 0.06,    // 1.3..2.6 px
        color, highlight,
      }));
      this.slots.push(-1 + (2 * i) / (this.count - 1) +
                      Math.sin(i * 1.7) * 0.012);
    }
  }

  /* Bind each strand root to a point on the scalp dome. The dome is an
     ellipse whose center sits above the face midline (toward the crown),
     with horizontal radius from the cheek-to-cheek width and vertical
     radius from the forehead-to-chin height, so roots cover the actual
     top of the head and temples — not the chin. */
  bindRoots(head) {
    const H = head.height || head.width * 1.3;
    const cosA = Math.cos(head.angle);
    const sinA = Math.sin(head.angle);
    const rx = head.width * 0.55;
    const ry = H * 0.55;
    const liftY = -H * 0.45;                         // dome center → above forehead
    for (let i = 0; i < this.count; i++) {
      const t = this.slots[i] * (Math.PI * 0.39);   // ±70°: roots cluster around the crown so hair falls down the face
      const lx = Math.sin(t) * rx;
      const ly = -Math.cos(t) * ry + liftY;
      const x = head.cx + lx * cosA - ly * sinA;
      const y = head.cy + lx * sinA + ly * cosA;
      this.strands[i].setRoot(x, y);
    }
    // Debug marker — confirms a fresh build is loaded.
    if (!this._loggedBindStats) {
      console.log('[hair] bindRoots v2', { H, rx, ry, liftY });
      this._loggedBindStats = true;
    }
  }

  update(ambientWind) {
    for (const s of this.strands) s.update(ambientWind);
  }

  draw(ctx) {
    for (const s of this.strands) s.draw(ctx);
  }

  cutLine(p1, p2) {
    let count = 0;
    for (const s of this.strands) {
      for (let i = 1; i < s.alive; i++) {
        const a = s.points[i - 1];
        const b = s.points[i];
        if (segIntersect(p1.x, p1.y, p2.x, p2.y, a.x, a.y, b.x, b.y)) {
          if (s.cutAt(i)) count++;
          break;
        }
      }
    }
    return count;
  }

  cutAround(x, y, radius) {
    let count = 0;
    const r2 = radius * radius;
    for (const s of this.strands) {
      for (let i = 1; i < s.alive; i++) {
        const p = s.points[i];
        const dx = p.x - x, dy = p.y - y;
        if (dx * dx + dy * dy < r2) {
          if (s.cutAt(i)) count++;
          break;
        }
      }
    }
    return count;
  }

  blow(sx, sy, dx, dy, strength, radius) {
    for (const s of this.strands) {
      s.applyWind(sx, sy, dx, dy, strength, radius);
    }
  }

  pinch(tx, ty, radius, strength) {
    let total = 0;
    for (const s of this.strands) {
      if (s.pinch(tx, ty, radius, strength) >= 0) total++;
    }
    return total;
  }

  resetAll(head) {
    this.bindRoots(head);
    for (const s of this.strands) {
      s.reset(s.points[0].x, s.points[0].y);
    }
  }
}

function segIntersect(ax, ay, bx, by, cx, cy, dx, dy) {
  const d = (bx - ax) * (dy - cy) - (by - ay) * (dx - cx);
  if (Math.abs(d) < 1e-6) return false;
  const t = ((cx - ax) * (dy - cy) - (cy - ay) * (dx - cx)) / d;
  const u = ((cx - ax) * (by - ay) - (cy - ay) * (bx - ax)) / d;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1;
}
