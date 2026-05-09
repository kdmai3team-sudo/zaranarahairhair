/* Verlet-based hair physics for soft, swaying strands.
   Each strand is a chain of points with distance + bend constraints. */

(function (global) {
  'use strict';

  const SEGMENTS = 28;
  const SEG_LEN = 9;
  const GRAVITY = 0.42;
  const DAMPING = 0.985;
  const CONSTRAINT_ITERS = 6;
  const BEND_STIFFNESS = 0.18;

  class HairPoint {
    constructor(x, y) {
      this.x = x;
      this.y = y;
      this.px = x;
      this.py = y;
      this.pinned = false;
    }

    addForce(fx, fy) {
      this.x += fx;
      this.y += fy;
    }
  }

  class HairStrand {
    constructor(rootX, rootY, opts = {}) {
      this.segments = opts.segments || SEGMENTS;
      this.segLen = opts.segLen || SEG_LEN;
      this.thickness = opts.thickness || 1.4;
      this.color = opts.color || 'rgba(28, 22, 18, 0.92)';
      this.highlight = opts.highlight || 'rgba(120, 90, 70, 0.35)';
      this.phase = Math.random() * Math.PI * 2;
      this.curl = 0;            // 0 = straight, 1 = full perm
      this.curlSeed = Math.random() * 1000;
      this.alive = this.segments;

      this.points = [];
      for (let i = 0; i < this.segments; i++) {
        const p = new HairPoint(rootX + (Math.random() - 0.5) * 0.5,
                                rootY + i * this.segLen);
        if (i === 0) p.pinned = true;
        this.points.push(p);
      }
    }

    setRoot(x, y) {
      const root = this.points[0];
      root.x = x;
      root.y = y;
      root.px = x;
      root.py = y;
    }

    update(dt, wind) {
      const len = this.alive;
      for (let i = 1; i < len; i++) {
        const p = this.points[i];
        const vx = (p.x - p.px) * DAMPING;
        const vy = (p.y - p.py) * DAMPING;
        p.px = p.x;
        p.py = p.y;
        p.x += vx;
        p.y += vy + GRAVITY;

        // Soft sway / breeze (depth-weighted)
        const depth = i / len;
        const w = wind * Math.sin(this.phase + i * 0.18) * (0.4 + depth * 0.8);
        p.x += w;
      }

      // Distance constraints
      for (let iter = 0; iter < CONSTRAINT_ITERS; iter++) {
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
            b.x += ox * 2;
            b.y += oy * 2;
          } else {
            a.x -= ox;
            a.y -= oy;
            b.x += ox;
            b.y += oy;
          }
        }

        // Bend constraint: pull each interior point gently toward the
        // midpoint of its neighbors so the strand doesn't kink.
        for (let i = 1; i < len - 1; i++) {
          const a = this.points[i - 1];
          const b = this.points[i];
          const c = this.points[i + 1];
          const mx = (a.x + c.x) * 0.5;
          const my = (a.y + c.y) * 0.5;
          b.x += (mx - b.x) * BEND_STIFFNESS;
          b.y += (my - b.y) * BEND_STIFFNESS;
        }

        // Apply curl/perm: nudge each point toward an offset from the
        // straight-line rest pose to introduce a wave.
        if (this.curl > 0) {
          const root = this.points[0];
          const tip = this.points[len - 1];
          let nx = tip.x - root.x;
          let ny = tip.y - root.y;
          const nlen = Math.sqrt(nx * nx + ny * ny) || 0.0001;
          nx /= nlen; ny /= nlen;
          // perpendicular
          const px = -ny;
          const py = nx;
          for (let i = 1; i < len; i++) {
            const t = i / (len - 1);
            const wave = Math.sin(t * Math.PI * 4 + this.curlSeed) * this.curl * 6.5;
            this.points[i].x += px * wave * 0.08;
            this.points[i].y += py * wave * 0.08;
          }
        }
      }
    }

    cutAt(index) {
      if (index <= 1 || index >= this.alive) return;
      this.alive = index;
    }

    permBy(amount) {
      this.curl = Math.min(1, this.curl + amount);
    }

    reset(rootX, rootY) {
      this.alive = this.segments;
      this.curl = 0;
      for (let i = 0; i < this.segments; i++) {
        const p = this.points[i];
        p.x = rootX + (Math.random() - 0.5) * 0.5;
        p.y = rootY + i * this.segLen;
        p.px = p.x;
        p.py = p.y;
      }
    }

    draw(ctx) {
      const len = this.alive;
      if (len < 2) return;

      // Smooth path with quadratic curves for silky look.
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

      // Subtle highlight stroke offset for sheen
      ctx.strokeStyle = this.highlight;
      ctx.lineWidth = this.thickness * 0.45;
      ctx.stroke();
    }
  }

  global.HairPoint = HairPoint;
  global.HairStrand = HairStrand;
})(window);
