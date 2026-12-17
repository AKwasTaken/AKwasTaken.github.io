(() => {
  const canvas = document.getElementById('sim-canvas');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');

  // --- Simulation State & Parameters ---
  const SENSOR_R = 0.55; // camera image plane radius r
  const WORLD_W = 10.0;  // meters
  const WORLD_H = 6.25;  // meters (matches 16:10 aspect ratio)

  const state = {
    mode: 'drag',          // 'drag' | 'draw' | 'fault'
    ncbfEnabled: true,
    alphaGain: 3.2,
    epsilon: 0.08,
    wLambda: 1.4,
    windSpeed: 0.0,
    windDirDeg: 35,
    gustTimer: 0,
    noiseLevel: 0.0,
    showPower: true,
    showGraph: true,
    showRad: true,
    showVec: false,
    showMargin: true,
    drones: [],
    polygon: [],           // Mission space Q vertices in world coords
    drawingPoly: [],
    isDrawing: false,
    draggedDroneId: null,
    minH: 0,
    holeCount: 0,
    coveragePct: 0
  };

  // --- Preset Mission Polygons Q ---
  const PRESETS = {
    pentagon: [
      { x: 5.0, y: 0.85 },
      { x: 8.1, y: 2.35 },
      { x: 7.2, y: 5.35 },
      { x: 2.8, y: 5.35 },
      { x: 1.9, y: 2.35 }
    ],
    corridor: [
      { x: 2.0, y: 0.9 },
      { x: 4.6, y: 0.9 },
      { x: 4.6, y: 3.4 },
      { x: 8.2, y: 3.4 },
      { x: 8.2, y: 5.4 },
      { x: 2.0, y: 5.4 }
    ],
    valley: [
      { x: 1.3, y: 1.6 },
      { x: 5.0, y: 1.1 },
      { x: 8.7, y: 1.6 },
      { x: 8.4, y: 4.9 },
      { x: 5.0, y: 4.3 },
      { x: 1.6, y: 4.9 }
    ]
  };

  // --- Coordinate Conversions ---
  function worldToScreen(wx, wy) {
    const rect = canvas.getBoundingClientRect();
    return {
      x: (wx / WORLD_W) * rect.width,
      y: (wy / WORLD_H) * rect.height
    };
  }

  function screenToWorld(sx, sy) {
    const rect = canvas.getBoundingClientRect();
    return {
      x: Math.max(0.2, Math.min(WORLD_W - 0.2, (sx / rect.width) * WORLD_W)),
      y: Math.max(0.2, Math.min(WORLD_H - 0.2, (sy / rect.height) * WORLD_H))
    };
  }

  function effectiveRadius(d) {
    const rawR = SENSOR_R * (d.z / d.lambda);
    if (!state.showMargin || state.noiseLevel <= 0) return rawR;
    return Math.max(0.25, rawR - state.noiseLevel * 1.4);
  }

  // --- Polygon Geometry & Minimum Drone Allotment ---
  function polygonArea(poly) {
    let area = 0;
    for (let i = 0; i < poly.length; i++) {
      const j = (i + 1) % poly.length;
      area += poly[i].x * poly[j].y - poly[j].x * poly[i].y;
    }
    return Math.abs(area) * 0.5;
  }

  function pointInPolygon(px, py, poly) {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const xi = poly[i].x, yi = poly[i].y;
      const xj = poly[j].x, yj = poly[j].y;
      const intersect = ((yi > py) !== (yj > py)) &&
        (px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-12) + xi);
      if (intersect) inside = !inside;
    }
    return inside;
  }

  function polygonCentroid(poly) {
    let cx = 0, cy = 0;
    for (const p of poly) { cx += p.x; cy += p.y; }
    return { x: cx / poly.length, y: cy / poly.length };
  }

  function allotDronesForPolygon(poly) {
    state.polygon = poly.map(p => ({ ...p }));
    const area = polygonArea(poly);
    const nomR = SENSOR_R * (2.2 / 1.0); // nominal z=2.2, lambda=1.0 -> R=1.21m
    const hexPackingEfficiency = 0.78;
    const count = Math.max(3, Math.min(18, Math.ceil(area / (hexPackingEfficiency * Math.PI * nomR * nomR))));

    const c = polygonCentroid(poly);
    const activeDrones = [];
    for (let i = 0; i < count; i++) {
      const angle = (2 * Math.PI * i) / count;
      const ring = i === 0 && count > 4 ? 0 : 0.45 + 0.15 * (i % 2);
      let px = c.x + Math.cos(angle) * ring;
      let py = c.y + Math.sin(angle) * ring;
      if (!pointInPolygon(px, py, poly)) {
        px = c.x + (Math.random() - 0.5) * 0.4;
        py = c.y + (Math.random() - 0.5) * 0.4;
      }
      activeDrones.push({
        id: i + 1,
        x: px,
        y: py,
        z: 2.15,
        lambda: 1.0,
        alive: true,
        uNom: [0, 0, 0, 0],
        uStar: [0, 0, 0, 0]
      });
    }
    state.drones = activeDrones;
  }

  // --- Weighted Power Diagram & Radical Center (Eq. 14, 15, 38) ---
  function radicalCenter(di, dj, dk) {
    const Ri = effectiveRadius(di);
    const Rj = effectiveRadius(dj);
    const Rk = effectiveRadius(dk);

    const wi = di.x * di.x + di.y * di.y - Ri * Ri;
    const wj = dj.x * dj.x + dj.y * dj.y - Rj * Rj;
    const wk = dk.x * dk.x + dk.y * dk.y - Rk * Rk;

    const A1 = 2 * (dj.x - di.x);
    const B1 = 2 * (dj.y - di.y);
    const C1 = wj - wi;

    const A2 = 2 * (dk.x - di.x);
    const B2 = 2 * (dk.y - di.y);
    const C2 = wk - wi;

    const det = A1 * B2 - A2 * B1;
    if (Math.abs(det) < 1e-6) return null; // Degenerate / collinear

    return {
      x: (C1 * B2 - C2 * B1) / det,
      y: (A1 * C2 - A2 * C1) / det
    };
  }

  // Check if trio {i, j, k} forms a valid regular power diagram vertex (dual triangulation)
  function computePowerTriangulation(aliveDrones) {
    const triangles = [];
    const n = aliveDrones.length;
    if (n < 3) return triangles;

    for (let a = 0; a < n - 2; a++) {
      for (let b = a + 1; b < n - 1; b++) {
        for (let c = b + 1; c < n; c++) {
          const di = aliveDrones[a];
          const dj = aliveDrones[b];
          const dk = aliveDrones[c];
          const v = radicalCenter(di, dj, dk);
          if (!v) continue;

          // Power distance at v for i, j, k is equal:
          const Ri = effectiveRadius(di);
          const pDistTri = (v.x - di.x) ** 2 + (v.y - di.y) ** 2 - Ri * Ri;

          // In a valid Power Diagram, no other agent m has strictly smaller power distance to v
          let isPowerVertex = true;
          for (let m = 0; m < n; m++) {
            if (m === a || m === b || m === c) continue;
            const dm = aliveDrones[m];
            const Rm = effectiveRadius(dm);
            const pDistM = (v.x - dm.x) ** 2 + (v.y - dm.y) ** 2 - Rm * Rm;
            if (pDistM < pDistTri - 1e-5) {
              isPowerVertex = false;
              break;
            }
          }

          if (isPowerVertex) {
            triangles.push({ i: di, j: dj, k: dk, v, pDist: pDistTri });
          }
        }
      }
    }
    return triangles;
  }

  // --- Candidate CBF Evaluation (Eq. 21-26) ---
  function cross2D(ax, ay, bx, by) {
    return ax * by - ay * bx;
  }

  function evaluateTriangleRules(di, dj, dk) {
    const v = radicalCenter(di, dj, dk);
    if (!v) return [1, 1, 1, 1];

    // Rule 1: -h_IJK (v outside edge IJ relative to K)
    const denom1 = cross2D(dj.x - di.x, dj.y - di.y, dk.x - di.x, dk.y - di.y);
    const num1 = cross2D(dj.x - di.x, dj.y - di.y, v.x - di.x, v.y - di.y);
    const h1 = Math.abs(denom1) > 1e-6 ? -(num1 / denom1) : 1.0;

    // Rule 2: -h_JKI (v outside edge JK relative to I)
    const denom2 = cross2D(dk.x - dj.x, dk.y - dj.y, di.x - dj.x, di.y - dj.y);
    const num2 = cross2D(dk.x - dj.x, dk.y - dj.y, v.x - dj.x, v.y - dj.y);
    const h2 = Math.abs(denom2) > 1e-6 ? -(num2 / denom2) : 1.0;

    // Rule 3: -h_KIJ (v outside edge KI relative to J)
    const denom3 = cross2D(di.x - dk.x, di.y - dk.y, dj.x - dk.x, dj.y - dk.y);
    const num3 = cross2D(di.x - dk.x, di.y - dk.y, v.x - dk.x, v.y - dk.y);
    const h3 = Math.abs(denom3) > 1e-6 ? -(num3 / denom3) : 1.0;

    // Rule 4: h_F (v inside FOV circle F_i, Eq. 24)
    const Ri = effectiveRadius(di);
    const h4 = Ri * Ri - ((v.x - di.x) ** 2 + (v.y - di.y) ** 2);

    return [h1, h2, h3, h4];
  }

  // Numerical partial derivative dh_{i, Delta, ell} / dp_i (4D vector)
  function gradientWrtDrone(di, dj, dk, ruleIdx) {
    const eps = 1e-4;
    const base = evaluateTriangleRules(di, dj, dk)[ruleIdx];
    const keys = ['x', 'y', 'z', 'lambda'];
    const grad = [0, 0, 0, 0];

    for (let idx = 0; idx < 4; idx++) {
      const k = keys[idx];
      const orig = di[k];
      di[k] = orig + eps;
      const plus = evaluateTriangleRules(di, dj, dk)[ruleIdx];
      di[k] = orig;
      grad[idx] = (plus - base) / eps;
    }
    return grad;
  }

  // --- Nominal Coverage Control Law (Section V intuition: spread + quality inside Q) ---
  function computeNominalControl(d, aliveDrones) {
    const poly = state.polygon;
    if (poly.length < 3) return [0, 0, 0, 0];

    // Sample points inside mission polygon Q to pull drones toward uncovered important areas
    let fx = 0, fy = 0;
    let weightSum = 0;
    const step = 0.45;
    const Rd = effectiveRadius(d);

    for (let gx = 0.4; gx < WORLD_W - 0.3; gx += step) {
      for (let gy = 0.4; gy < WORLD_H - 0.3; gy += step) {
        if (!pointInPolygon(gx, gy, poly)) continue;

        // Check distance to this drone vs nearest neighbor (Voronoi-like responsibility)
        const distSelf = Math.hypot(gx - d.x, gy - d.y);
        let minOther = Infinity;
        for (const other of aliveDrones) {
          if (other.id === d.id) continue;
          const distO = Math.hypot(gx - other.x, gy - other.y);
          if (distO < minOther) minOther = distO;
        }

        // Pull toward territory assigned to this drone, especially if barely covered
        if (distSelf <= minOther * 1.15) {
          const uncoveredBoost = distSelf > Rd * 0.85 ? 2.4 : 0.7;
          fx += (gx - d.x) * uncoveredBoost;
          fy += (gy - d.y) * uncoveredBoost;
          weightSum += uncoveredBoost;
        }
      }
    }

    let vx = weightSum > 0 ? (fx / weightSum) * 0.85 : 0;
    let vy = weightSum > 0 ? (fy / weightSum) * 0.85 : 0;

    // Gentle pairwise repulsion to reduce redundant FOV overlap (Section V)
    for (const other of aliveDrones) {
      if (other.id === d.id) continue;
      const dx = d.x - other.x;
      const dy = d.y - other.y;
      const dist = Math.hypot(dx, dy) + 1e-4;
      const idealSpacing = (Rd + effectiveRadius(other)) * 0.76;
      if (dist < idealSpacing) {
        const push = ((idealSpacing - dist) / idealSpacing) * 0.95;
        vx += (dx / dist) * push;
        vy += (dy / dist) * push;
      }
    }

    // Nominal altitude & zoom seek sharp resolution (moderate z ~ 2.1, lambda ~ 1.05)
    const vz = (2.1 - d.z) * 0.6;
    const vlam = (1.05 - d.lambda) * 0.5;

    return [vx, vy, vz, vlam];
  }

  // --- Algorithm 1: Distributed NCBF QP Solver (Dykstra's Weighted Projection) ---
  function solveNCBF_QP(d, triangles) {
    const uNom = d.uNom;
    if (!state.ncbfEnabled) return [...uNom];

    // Collect constraints: a^T u >= b
    const constraints = [];
    const invW = [1, 1, 1, 1 / Math.max(0.1, state.wLambda)];

    for (const tri of triangles) {
      let role = null;
      if (tri.i.id === d.id) role = [tri.i, tri.j, tri.k];
      else if (tri.j.id === d.id) role = [tri.j, tri.i, tri.k];
      else if (tri.k.id === d.id) role = [tri.k, tri.i, tri.j];
      if (!role) continue;

      const [di, dj, dk] = role;
      const rules = evaluateTriangleRules(di, dj, dk);
      const hTri = Math.max(...rules);

      // Almost-active set I_{i, Delta, eps}^k (Line 8-10 of Algorithm 1)
      for (let ell = 0; ell < 4; ell++) {
        if (Math.abs(rules[ell] - hTri) <= state.epsilon) {
          const a = gradientWrtDrone(di, dj, dk, ell);
          const b = -(1 / 3) * state.alphaGain * hTri;
          constraints.push({ a, b });
        }
      }
    }

    if (constraints.length === 0) return [...uNom];

    // Solve weighted QP: min (u - uNom)^T W (u - uNom) s.t. a_m^T u >= b_m
    let u = [...uNom];
    const increments = constraints.map(() => [0, 0, 0, 0]);

    for (let iter = 0; iter < 18; iter++) {
      let maxViolation = 0;
      for (let m = 0; m < constraints.length; m++) {
        const { a, b } = constraints[m];
        const inc = increments[m];

        // Dykstra residual step
        const p = [u[0] + inc[0], u[1] + inc[1], u[2] + inc[2], u[3] + inc[3]];
        const dot = a[0] * p[0] + a[1] * p[1] + a[2] * p[2] + a[3] * p[3];

        // Weighted norm ||a||_{W^-1}^2
        const normSq =
          a[0] * a[0] * invW[0] +
          a[1] * a[1] * invW[1] +
          a[2] * a[2] * invW[2] +
          a[3] * a[3] * invW[3];

        if (normSq > 1e-9 && dot < b) {
          const violation = b - dot;
          if (violation > maxViolation) maxViolation = violation;
          const step = violation / normSq;
          for (let k = 0; k < 4; k++) {
            const uNext = p[k] + step * invW[k] * a[k];
            inc[k] = p[k] - uNext;
            u[k] = uNext;
          }
        } else {
          for (let k = 0; k < 4; k++) {
            inc[k] = 0;
            u[k] = p[k];
          }
        }
      }
      if (maxViolation < 1e-5) break;
    }

    // Clamp max physical actuator speeds
    const maxV = 2.4;
    for (let k = 0; k < 4; k++) {
      u[k] = Math.max(-maxV, Math.min(maxV, u[k]));
    }
    return u;
  }

  // --- Physics & Step Loop ---
  function stepSimulation(dt) {
    const alive = state.drones.filter(d => d.alive);
    const triangles = computePowerTriangulation(alive);

    // Track global min barrier h and internal hole count
    let minH = Infinity;
    let holes = 0;
    for (const tri of triangles) {
      const rules = evaluateTriangleRules(tri.i, tri.j, tri.k);
      const hTri = Math.max(...rules);
      if (hTri < minH) minH = hTri;
      if (hTri < -1e-3) holes++;
    }
    state.minH = triangles.length > 0 ? minH : 0;
    state.holeCount = holes;

    // Wind vector
    const gustBoost = state.gustTimer > 0 ? 1.6 : 0;
    if (state.gustTimer > 0) state.gustTimer = Math.max(0, state.gustTimer - dt);
    const totalWind = state.windSpeed + gustBoost;
    const radDir = (state.windDirDeg * Math.PI) / 180;
    const wx = Math.cos(radDir) * totalWind * 0.45;
    const wy = Math.sin(radDir) * totalWind * 0.45;

    // Compute nominal & safe commands for every active drone
    for (const d of alive) {
      d.uNom = computeNominalControl(d, alive);
      d.uStar = solveNCBF_QP(d, triangles);
    }

    // Break degenerate 4-drone diamond deadlocks (Theorem 5 saddle point)
    for (const tri of triangles) {
      const rules = evaluateTriangleRules(tri.i, tri.j, tri.k);
      const hTri = Math.max(...rules);
      if (hTri < 0.005) {
        const members = [tri.i, tri.j, tri.k];
        for (const m of members) {
          const dx = tri.v.x - m.x;
          const dy = tri.v.y - m.y;
          const dist = Math.hypot(dx, dy) || 1;
          // Nudge drones slightly toward the radical center + climb slightly
          m.uNom[0] += (dx / dist) * 0.65;
          m.uNom[1] += (dy / dist) * 0.65;
          m.uNom[2] += 0.35; // slight altitude increase expands FOV radius R_i
          m.uStar = solveNCBF_QP(m, triangles);
        }
      }
    }

    // Integrate kinematics (Eq. 13 + external wind disturbance)
    for (const d of alive) {
      if (d.id === state.draggedDroneId) continue;
      const jitterX = state.noiseLevel > 0 ? (Math.random() - 0.5) * state.noiseLevel * 0.8 : 0;
      const jitterY = state.noiseLevel > 0 ? (Math.random() - 0.5) * state.noiseLevel * 0.8 : 0;

      d.x += (d.uStar[0] + wx + jitterX) * dt;
      d.y += (d.uStar[1] + wy + jitterY) * dt;
      d.z += d.uStar[2] * dt;
      d.lambda += d.uStar[3] * dt;

      // Physical bounds
      d.x = Math.max(0.3, Math.min(WORLD_W - 0.3, d.x));
      d.y = Math.max(0.3, Math.min(WORLD_H - 0.3, d.y));
      d.z = Math.max(1.0, Math.min(4.2, d.z));
      d.lambda = Math.max(0.55, Math.min(1.8, d.lambda));
    }

    // Estimate mission coverage percentage inside Q
    if (state.polygon.length >= 3) {
      let insidePts = 0, coveredPts = 0;
      for (let gx = 0.25; gx < WORLD_W - 0.2; gx += 0.32) {
        for (let gy = 0.25; gy < WORLD_H - 0.2; gy += 0.32) {
          if (!pointInPolygon(gx, gy, state.polygon)) continue;
          insidePts++;
          for (const d of alive) {
            if (Math.hypot(gx - d.x, gy - d.y) <= effectiveRadius(d)) {
              coveredPts++;
              break;
            }
          }
        }
      }
      state.coveragePct = insidePts > 0 ? Math.round((coveredPts / insidePts) * 100) : 0;
    }

    return triangles;
  }

  // --- Rendering ---
  function render(triangles) {
    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    if (canvas.width !== Math.round(rect.width * dpr) || canvas.height !== Math.round(rect.height * dpr)) {
      canvas.width = Math.round(rect.width * dpr);
      canvas.height = Math.round(rect.height * dpr);
    }
    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, rect.width, rect.height);

    // Subtle coordinate grid
    ctx.strokeStyle = 'rgba(71, 85, 105, 0.08)';
    ctx.lineWidth = 1;
    for (let gx = 1; gx < WORLD_W; gx += 1) {
      const p = worldToScreen(gx, 0);
      ctx.beginPath();
      ctx.moveTo(p.x, 0);
      ctx.lineTo(p.x, rect.height);
      ctx.stroke();
    }
    for (let gy = 1; gy < WORLD_H; gy += 1) {
      const p = worldToScreen(0, gy);
      ctx.beginPath();
      ctx.moveTo(0, p.y);
      ctx.lineTo(rect.width, p.y);
      ctx.stroke();
    }

    // 1. Draw Mission Space Q
    const activePoly = state.isDrawing ? state.drawingPoly : state.polygon;
    if (activePoly.length > 1) {
      ctx.beginPath();
      activePoly.forEach((pt, idx) => {
        const s = worldToScreen(pt.x, pt.y);
        if (idx === 0) ctx.moveTo(s.x, s.y);
        else ctx.lineTo(s.x, s.y);
      });
      if (!state.isDrawing) ctx.closePath();
      ctx.fillStyle = 'rgba(189, 93, 63, 0.06)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(51, 51, 51, 0.45)';
      ctx.setLineDash([6, 4]);
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.setLineDash([]);
    }

    const alive = state.drones.filter(d => d.alive);

    // 2. Draw Quadcopter FOV Circles F_i
    for (const d of alive) {
      const center = worldToScreen(d.x, d.y);
      const rPx = (effectiveRadius(d) / WORLD_W) * rect.width;

      ctx.beginPath();
      ctx.arc(center.x, center.y, rPx, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(71, 85, 105, 0.14)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(71, 85, 105, 0.45)';
      ctx.lineWidth = 1.25;
      ctx.stroke();
    }

    // 3. Draw Delaunay Communication Graph G(t) & Power Diagram Radical Axes
    for (const tri of triangles) {
      const si = worldToScreen(tri.i.x, tri.i.y);
      const sj = worldToScreen(tri.j.x, tri.j.y);
      const sk = worldToScreen(tri.k.x, tri.k.y);
      const sv = worldToScreen(tri.v.x, tri.v.y);

      const rules = evaluateTriangleRules(tri.i, tri.j, tri.k);
      const hTri = Math.max(...rules);
      const isHole = hTri < -1e-3;

      if (isHole) {
        ctx.beginPath();
        ctx.moveTo(si.x, si.y);
        ctx.lineTo(sj.x, sj.y);
        ctx.lineTo(sk.x, sk.y);
        ctx.closePath();
        ctx.fillStyle = 'rgba(189, 93, 63, 0.22)';
        ctx.fill();
      }

      if (state.showGraph) {
        ctx.strokeStyle = isHole ? 'rgba(189, 93, 63, 0.85)' : 'rgba(51, 51, 51, 0.22)';
        ctx.lineWidth = isHole ? 1.8 : 1;
        ctx.beginPath();
        ctx.moveTo(si.x, si.y);
        ctx.lineTo(sj.x, sj.y);
        ctx.lineTo(sk.x, sk.y);
        ctx.closePath();
        ctx.stroke();
      }

      // Radical axes from radical center v_{ijk} perpendicular to each triangle edge
      if (state.showPower) {
        ctx.strokeStyle = 'rgba(51, 51, 51, 0.32)';
        ctx.setLineDash([3, 3]);
        ctx.lineWidth = 1;
        const pairs = [[tri.i, tri.j], [tri.j, tri.k], [tri.k, tri.i]];
        for (const [a, b] of pairs) {
          const mx = (a.x + b.x) * 0.5;
          const my = (a.y + b.y) * 0.5;
          // Project v onto perpendicular bisector direction
          const dx = -(b.y - a.y);
          const dy = b.x - a.x;
          const len = Math.hypot(dx, dy) || 1;
          const dirX = dx / len, dirY = dy / len;
          // Ensure ray points toward midpoint side from v
          const dot = (mx - tri.v.x) * dirX + (my - tri.v.y) * dirY;
          const sign = dot >= 0 ? 1 : -1;
          const endW = { x: tri.v.x + sign * dirX * 0.75, y: tri.v.y + sign * dirY * 0.75 };
          const endS = worldToScreen(endW.x, endW.y);

          ctx.beginPath();
          ctx.moveTo(sv.x, sv.y);
          ctx.lineTo(endS.x, endS.y);
          ctx.stroke();
        }
        ctx.setLineDash([]);
      }

      // Radical center v_{ijk} dot
      if (state.showRad) {
        ctx.beginPath();
        ctx.arc(sv.x, sv.y, isHole ? 5 : 3.5, 0, Math.PI * 2);
        ctx.fillStyle = isHole ? '#bd5d3f' : '#333333';
        ctx.fill();
      }
    }

    // 4. Draw Quadcopters & Velocity Vectors
    for (const d of state.drones) {
      const s = worldToScreen(d.x, d.y);

      if (!d.alive) {
        // Malfunctioned / offline drone marker
        ctx.strokeStyle = '#bd5d3f';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(s.x - 6, s.y - 6);
        ctx.lineTo(s.x + 6, s.y + 6);
        ctx.moveTo(s.x + 6, s.y - 6);
        ctx.lineTo(s.x - 6, s.y + 6);
        ctx.stroke();
        continue;
      }

      if (state.showVec) {
        // Nominal vector (dashed slate)
        ctx.strokeStyle = 'rgba(71, 85, 105, 0.6)';
        ctx.setLineDash([3, 2]);
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(s.x, s.y);
        ctx.lineTo(s.x + d.uNom[0] * 26, s.y + d.uNom[1] * 26);
        ctx.stroke();
        ctx.setLineDash([]);

        // Safe filtered vector u* (solid terracotta)
        ctx.strokeStyle = '#bd5d3f';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(s.x, s.y);
        ctx.lineTo(s.x + d.uStar[0] * 26, s.y + d.uStar[1] * 26);
        ctx.stroke();
      }

      // Quadcopter body
      ctx.beginPath();
      ctx.arc(s.x, s.y, 5.5, 0, Math.PI * 2);
      ctx.fillStyle = '#333333';
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#f8f4f2';
      ctx.stroke();

      // Drone ID & altitude/zoom tag
      ctx.fillStyle = '#1e293b';
      ctx.font = '600 10px Outfit, sans-serif';
      ctx.fillText(`#${d.id}`, s.x + 8, s.y - 4);
    }

    ctx.restore();
  }

  // --- UI & Telemetry Updates ---
  function updateTelemetry() {
    const aliveCount = state.drones.filter(d => d.alive).length;
    document.getElementById('stat-drones').textContent = `${aliveCount} / ${state.drones.length}`;

    const hEl = document.getElementById('stat-hbar');
    hEl.textContent = (state.minH >= 0 ? '+' : '') + state.minH.toFixed(2);
    hEl.classList.toggle('is-danger', state.minH < 0);

    const holeEl = document.getElementById('stat-holes');
    holeEl.textContent = String(state.holeCount);
    holeEl.classList.toggle('is-danger', state.holeCount > 0);

    document.getElementById('stat-cov').textContent = `${state.coveragePct}%`;
  }

  // --- Pointer Interactions (Drag, Draw Polygon Q, Toggle Fault) ---
  function getPointerPos(e) {
    const rect = canvas.getBoundingClientRect();
    const clientX = e.touches ? e.touches[0].clientX : e.clientX;
    const clientY = e.touches ? e.touches[0].clientY : e.clientY;
    return { x: clientX - rect.left, y: clientY - rect.top };
  }

  canvas.addEventListener('pointerdown', (e) => {
    const pos = getPointerPos(e);
    const w = screenToWorld(pos.x, pos.y);

    if (state.mode === 'draw') {
      state.isDrawing = true;
      state.drawingPoly = [w];
      return;
    }

    // Find closest drone
    let closest = null, bestDist = 0.45;
    for (const d of state.drones) {
      const dist = Math.hypot(d.x - w.x, d.y - w.y);
      if (dist < bestDist) {
        bestDist = dist;
        closest = d;
      }
    }

    if (!closest) return;

    if (state.mode === 'fault') {
      closest.alive = !closest.alive;
    } else if (state.mode === 'drag' && closest.alive) {
      state.draggedDroneId = closest.id;
    }
  });

  canvas.addEventListener('pointermove', (e) => {
    const pos = getPointerPos(e);
    const w = screenToWorld(pos.x, pos.y);

    if (state.mode === 'draw' && state.isDrawing) {
      const last = state.drawingPoly[state.drawingPoly.length - 1];
      if (Math.hypot(w.x - last.x, w.y - last.y) > 0.25) {
        state.drawingPoly.push(w);
      }
      return;
    }

    if (state.draggedDroneId !== null) {
      const d = state.drones.find(item => item.id === state.draggedDroneId);
      if (d) {
        d.x = w.x;
        d.y = w.y;
      }
    }
  });

  window.addEventListener('pointerup', () => {
    if (state.mode === 'draw' && state.isDrawing) {
      state.isDrawing = false;
      if (state.drawingPoly.length >= 3) {
        allotDronesForPolygon(state.drawingPoly);
      }
      state.drawingPoly = [];
    }
    state.draggedDroneId = null;
  });

  // --- Wire Up Controls ---
  const hudHint = document.getElementById('sim-hud-hint');
  const HINTS = {
    drag: 'Drag any drone to test barrier repulsion, or switch to <strong>Draw Region</strong> to sketch a custom polygon.',
    draw: 'Click and drag a closed loop on the canvas to define mission space $\\mathcal{Q}$ and auto-allot minimum drones.',
    fault: 'Click any drone to disable or restore it mid-flight and observe graph re-triangulation.'
  };

  document.querySelectorAll('[data-mode]').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('[data-mode]').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      state.mode = btn.dataset.mode;
      hudHint.innerHTML = HINTS[state.mode];
      if (window.renderMath) window.renderMath();
    });
  });

  document.querySelectorAll('[data-preset]').forEach(btn => {
    btn.addEventListener('click', () => {
      const poly = PRESETS[btn.dataset.preset];
      if (poly) allotDronesForPolygon(poly);
    });
  });

  const ncbfBtn = document.getElementById('btn-ncbf-toggle');
  ncbfBtn.addEventListener('click', () => {
    state.ncbfEnabled = !state.ncbfEnabled;
    ncbfBtn.setAttribute('aria-pressed', String(state.ncbfEnabled));
    ncbfBtn.textContent = `NCBF Filter: ${state.ncbfEnabled ? 'ON' : 'OFF'}`;
  });

  function bindSlider(id, valId, key, fmt) {
    const el = document.getElementById(id);
    const out = document.getElementById(valId);
    el.addEventListener('input', () => {
      state[key] = parseFloat(el.value);
      out.textContent = fmt(state[key]);
    });
  }

  bindSlider('ctrl-alpha', 'val-alpha', 'alphaGain', v => v.toFixed(1));
  bindSlider('ctrl-eps', 'val-eps', 'epsilon', v => v.toFixed(2));
  bindSlider('ctrl-wlam', 'val-wlam', 'wLambda', v => v.toFixed(1));
  bindSlider('ctrl-wind', 'val-wind', 'windSpeed', v => v.toFixed(1));
  bindSlider('ctrl-wind-dir', 'val-wind-dir', 'windDirDeg', v => `${Math.round(v)}°`);
  bindSlider('ctrl-noise', 'val-noise', 'noiseLevel', v => v.toFixed(2));

  document.getElementById('btn-add-drone').addEventListener('click', () => {
    if (state.drones.length >= 22) return;
    const c = polygonCentroid(state.polygon);
    const nextId = state.drones.reduce((m, d) => Math.max(m, d.id), 0) + 1;
    state.drones.push({
      id: nextId,
      x: c.x + (Math.random() - 0.5) * 0.5,
      y: c.y + (Math.random() - 0.5) * 0.5,
      z: 2.15,
      lambda: 1.0,
      alive: true,
      uNom: [0, 0, 0, 0],
      uStar: [0, 0, 0, 0]
    });
  });

  document.getElementById('btn-rem-drone').addEventListener('click', () => {
    if (state.drones.length > 3) state.drones.pop();
  });

  document.getElementById('btn-reset-sim').addEventListener('click', () => {
    allotDronesForPolygon(state.polygon);
  });

  document.getElementById('btn-gust').addEventListener('click', () => {
    state.gustTimer = 1.4;
  });

  document.getElementById('btn-kill-drone').addEventListener('click', () => {
    const alive = state.drones.filter(d => d.alive);
    if (alive.length > 3) {
      alive[Math.floor(Math.random() * alive.length)].alive = false;
    }
  });

  document.getElementById('btn-heal-all').addEventListener('click', () => {
    state.drones.forEach(d => { d.alive = true; });
  });

  function bindCheck(id, key) {
    const el = document.getElementById(id);
    el.addEventListener('change', () => { state[key] = el.checked; });
  }
  bindCheck('chk-power', 'showPower');
  bindCheck('chk-graph', 'showGraph');
  bindCheck('chk-rad', 'showRad');
  bindCheck('chk-vec', 'showVec');
  bindCheck('chk-margin', 'showMargin');

  // --- Initialize & Main Animation Loop ---
  allotDronesForPolygon(PRESETS.pentagon);

  let lastTime = performance.now();
  function loop(now) {
    const dt = Math.min(0.033, (now - lastTime) / 1000);
    lastTime = now;

    const triangles = stepSimulation(dt);
    render(triangles);
    updateTelemetry();

    requestAnimationFrame(loop);
  }
  requestAnimationFrame(loop);
})();
