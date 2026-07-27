/*
 * Bottle — 페이지 전체를 관통하는 비행 배경
 *
 * 스크롤이 곧 카메라의 위치다. 페이지를 내리면 카메라가 z축을 따라 날아가고,
 * 각 섹션 앞에는 그 섹션이 말하는 것을 형상화한 오브젝트가 놓여 있다.
 *   히어로 → 모토: 흩어진 데이터 조각 사이를 지난다
 *   모토 → 제품: 조각이 중심으로 모인다
 *   제품 → ERP: 표준 모듈 게이트를 통과한다
 *   ERP → 하단: 자동화 파이프라인을 따라 ERP 코어에 도착한다
 *
 * 사전 렌더 영상 대신 캔버스에서 매 프레임 3D 투영을 직접 계산한다.
 */
(function () {
  "use strict";

  var canvas = document.getElementById("flightCanvas");
  if (!canvas) return;
  var ctx = canvas.getContext("2d", { alpha: true });
  var reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  /* 섹션이 화면 중앙에 올 때 카메라가 도달할 z 좌표 */
  var STOPS = [
    { id: "top", z: 0 },
    { id: "mission", z: 1900 },
    { id: "products", z: 4200 },
    { id: "erp", z: 6600 },
    { id: "subscribe", z: 8600 },
    { id: "contact", z: 9600 }
  ];
  var FAR = 3400;

  var SHARD_LABELS = [
    "엑셀 재고표", "수기 장부", "카톡 주문", "메일 견적",
    "종이 전표", "FAX 발주", "담당자 메모", "중복 입력",
    "누락된 단가", "지난달 마감", "거래처 명함", "주문 취소분"
  ];
  var GATE_LABELS = ["재고 · 생산", "구매 · 발주", "영업 · 정산", "회계 연동", "커스텀 개발"];
  var STREAM_LABELS = ["AUTO", "SYNC", "ALERT", "REPORT"];

  var W = 0, H = 0, DPR = 1, focal = 900;
  var world = null, path = null;
  var progress = 0, target = 0, clock = 0, needsFrame = true;

  function seeded(seed) {
    return function () {
      seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
      var t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function smooth(t) { return t * t * (3 - 2 * t); }
  function lerp(a, b, t) { return a + (b - a) * t; }

  /* ── 월드 구성 ────────────────────────────────────────────── */
  function buildWorld() {
    var rand = seeded(20260727);
    var density = clamp(W / 1280, 0.4, 1);

    var dust = [];
    var dustCount = Math.round(680 * density);
    for (var i = 0; i < dustCount; i++) {
      dust.push({
        x: (rand() - 0.5) * 4200, y: (rand() - 0.5) * 2400,
        z: rand() * 10400, s: 0.6 + rand() * 1.8, p: rand() * 6.28
      });
    }

    /* 히어로~모토 구간: 흩어진 기록 */
    var shards = [];
    for (var j = 0; j < SHARD_LABELS.length; j++) {
      var side = j % 2 ? 1 : -1;
      shards.push({
        x: side * (260 + rand() * 620), y: (rand() - 0.5) * 900,
        z: 500 + j * 210 + rand() * 90,
        w: 210 + rand() * 90, h: 118 + rand() * 40,
        spin: 0.16 + rand() * 0.3, tilt: rand() * 6.28,
        label: SHARD_LABELS[j]
      });
    }

    /* 제품~ERP 구간: 통과하는 표준 모듈 게이트 */
    var gates = [];
    for (var g = 0; g < 16; g++) {
      gates.push({
        z: 4500 + g * 190, r: 340 - g * 5, roll: g * 0.17,
        label: g % 3 === 1 ? GATE_LABELS[((g - 1) / 3) | 0] : null
      });
    }

    /* ERP 구간: 흐르는 자동화 파이프라인 */
    var streams = [];
    for (var s = 0; s < 14; s++) {
      var ang = (s / 14) * 6.28 + 0.3;
      var rad = 260 + (s % 4) * 120;
      streams.push({
        x: Math.cos(ang) * rad, y: Math.sin(ang) * rad * 0.62,
        z0: 6800, z1: 9800, speed: 900 + (s % 4) * 260, offset: rand(),
        label: s % 4 === 0 ? STREAM_LABELS[(s / 4) | 0] : null
      });
    }

    /* 도착점: ERP 코어 */
    var t = (1 + Math.sqrt(5)) / 2;
    var verts = [
      [-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0],
      [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t],
      [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]
    ].map(function (v) {
      var len = Math.hypot(v[0], v[1], v[2]);
      return [v[0] / len, v[1] / len, v[2] / len];
    });
    var edges = [];
    for (var a = 0; a < verts.length; a++) {
      for (var b = a + 1; b < verts.length; b++) {
        if (Math.hypot(verts[a][0] - verts[b][0], verts[a][1] - verts[b][1], verts[a][2] - verts[b][2]) < 1.2) {
          edges.push([a, b]);
        }
      }
    }

    world = {
      dust: dust, shards: shards, gates: gates, streams: streams,
      core: {
        x: W < 860 ? 0 : 620, y: W < 860 ? 260 : -20, z: 11000,
        radius: W < 860 ? 300 : 430, verts: verts, edges: edges
      }
    };
  }

  /* ── 스크롤 → 카메라 z 매핑 ───────────────────────────────
     섹션의 실제 위치를 읽어 표를 만든다. 페이지 길이가 달라져도
     각 섹션 앞에서 의도한 장면이 나오도록 유지된다. */
  function buildPath() {
    var travel = Math.max(document.documentElement.scrollHeight - window.innerHeight, 1);
    var keys = [];
    for (var i = 0; i < STOPS.length; i++) {
      var el = document.getElementById(STOPS[i].id);
      if (!el) continue;
      var top = el.getBoundingClientRect().top + window.scrollY;
      keys.push({ p: clamp(top / travel, 0, 1), z: STOPS[i].z });
    }
    if (!keys.length) keys = [{ p: 0, z: 0 }, { p: 1, z: 9600 }];
    if (keys[0].p > 0) keys.unshift({ p: 0, z: 0 });
    if (keys[keys.length - 1].p < 1) keys.push({ p: 1, z: keys[keys.length - 1].z + 900 });
    path = keys;
  }

  function zAt(p) {
    for (var i = 1; i < path.length; i++) {
      if (p <= path[i].p || i === path.length - 1) {
        var a = path[i - 1], b = path[i];
        var span = Math.max(b.p - a.p, 0.0001);
        return lerp(a.z, b.z, smooth(clamp((p - a.p) / span, 0, 1)));
      }
    }
    return 0;
  }

  var cam = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, roll: 0 };
  function updateCamera(p) {
    cam.z = zAt(p);
    cam.x = Math.sin(p * 5.6) * 200 * (1 - p * 0.55);
    cam.y = Math.sin(p * 4.1 + 1.1) * 100 - p * 40;
    cam.yaw = -Math.cos(p * 5.6) * 0.08;
    cam.pitch = Math.cos(p * 4.1 + 1.1) * 0.045;
    cam.roll = Math.sin(p * 3.4) * 0.05;
  }

  function project(x, y, z) {
    var dx = x - cam.x, dy = y - cam.y, dz = z - cam.z;
    var cy = Math.cos(cam.yaw), sy = Math.sin(cam.yaw);
    var x1 = dx * cy - dz * sy, z1 = dx * sy + dz * cy;
    var cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch);
    var y1 = dy * cp - z1 * sp, z2 = dy * sp + z1 * cp;
    if (z2 < 60) return null;
    var cr = Math.cos(cam.roll), sr = Math.sin(cam.roll);
    var k = focal / z2;
    return { x: W / 2 + (x1 * cr - y1 * sr) * k, y: H / 2 + (x1 * sr + y1 * cr) * k, k: k, z: z2 };
  }

  function fog(z) { return clamp(1 - z / FAR, 0, 1); }

  /* ── 그리기 ──────────────────────────────────────────────── */
  function drawGrid() {
    var step = 420;
    var startZ = Math.floor(cam.z / step) * step;
    var alpha = 0.85 - clamp((progress - 0.55) / 0.3, 0, 1) * 0.7;
    if (alpha <= 0.02) return;
    ctx.lineWidth = 1;
    for (var yi = 0; yi < 2; yi++) {
      var gy = yi === 0 ? 640 : -640;
      for (var i = 0; i < 9; i++) {
        var a = project(-2600, gy, startZ + i * step), b = project(2600, gy, startZ + i * step);
        if (!a || !b) continue;
        ctx.strokeStyle = "rgba(79,124,255," + (fog(a.z) * 0.16 * alpha).toFixed(3) + ")";
        ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
      }
      for (var xi = -6; xi <= 6; xi++) {
        var p1 = project(xi * step, gy, startZ), p2 = project(xi * step, gy, startZ + 8 * step);
        if (!p1 || !p2) continue;
        ctx.strokeStyle = "rgba(79,124,255," + (0.08 * alpha).toFixed(3) + ")";
        ctx.beginPath(); ctx.moveTo(p1.x, p1.y); ctx.lineTo(p2.x, p2.y); ctx.stroke();
      }
    }
  }

  function drawDust() {
    var span = 10400;
    for (var i = 0; i < world.dust.length; i++) {
      var d = world.dust[i], z = d.z;
      while (z < cam.z - 200) z += span;
      while (z > cam.z + span) z -= span;
      var p = project(d.x, d.y, z);
      if (!p || p.z > FAR) continue;
      var f = fog(p.z);
      var tw = 0.55 + 0.45 * Math.sin(clock * 1.4 + d.p);
      ctx.fillStyle = "rgba(150,185,255," + (f * f * tw * 0.8).toFixed(3) + ")";
      var r = clamp(d.s * p.k * 2.6, 0.5, 3.6);
      ctx.fillRect(p.x, p.y, r, r);
    }
  }

  function poly(pts, stroke, fill, lw) {
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (var i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
    ctx.closePath();
    if (fill) { ctx.fillStyle = fill; ctx.fill(); }
    if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = lw || 1; ctx.stroke(); }
  }

  function drawShards() {
    var pull = clamp((progress - 0.2) / 0.14, 0, 1);
    for (var i = 0; i < world.shards.length; i++) {
      var s = world.shards[i];
      var ang = s.tilt + clock * s.spin;
      var ca = Math.cos(ang), sa = Math.sin(ang);
      var cx = lerp(s.x, s.x * 0.12, smooth(pull)), cy = lerp(s.y, s.y * 0.12, smooth(pull));
      var hw = s.w / 2, hh = s.h / 2;
      var corners = [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]];
      var pts = [], ok = true;
      for (var c = 0; c < 4; c++) {
        var p = project(cx + corners[c][0] * ca, cy + corners[c][1], s.z + corners[c][0] * sa);
        if (!p) { ok = false; break; }
        pts.push(p);
      }
      if (!ok || pts[0].z > FAR) continue;
      var f = fog(pts[0].z), tone = lerp(0.35, 1, pull);
      poly(pts,
        "rgba(121," + Math.round(lerp(134, 161, tone)) + ",255," + (f * 0.5).toFixed(3) + ")",
        "rgba(" + Math.round(lerp(14, 20, tone)) + "," + Math.round(lerp(20, 38, tone)) + "," + Math.round(lerp(36, 82, tone)) + "," + (f * 0.62).toFixed(3) + ")", 1);
      if (pts[0].k > 0.22 && f > 0.2 && Math.abs(sa) < 0.86) {
        ctx.fillStyle = "rgba(200,218,255," + (f * 0.78).toFixed(3) + ")";
        ctx.font = Math.round(clamp(26 * pts[0].k, 11, 24)) + "px 'Pretendard', system-ui, sans-serif";
        ctx.textAlign = "center"; ctx.textBaseline = "middle";
        ctx.fillText(s.label, (pts[0].x + pts[2].x) / 2, (pts[0].y + pts[2].y) / 2);
      }
    }
  }

  function drawGates() {
    for (var i = 0; i < world.gates.length; i++) {
      var g = world.gates[i];
      if (g.z < cam.z - 40 || g.z - cam.z > FAR) continue;
      var roll = g.roll + clock * 0.08;
      var ca = Math.cos(roll), sa = Math.sin(roll);
      var corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
      var pts = [], ok = true;
      for (var c = 0; c < 4; c++) {
        var lx = corners[c][0] * g.r, ly = corners[c][1] * g.r;
        var p = project(lx * ca - ly * sa, lx * sa + ly * ca, g.z);
        if (!p) { ok = false; break; }
        pts.push(p);
      }
      if (!ok) continue;
      var f = fog(pts[0].z);
      var glow = 0.35 + 0.35 * Math.sin(clock * 1.2 - i * 0.6);
      poly(pts, "rgba(126,166,255," + (f * (0.4 + glow * 0.4)).toFixed(3) + ")", null, 1.4);
      if (g.label && pts[0].k > 0.16 && pts[0].k < 0.6 && f > 0.25) {
        ctx.fillStyle = "rgba(150,182,255," + (f * 0.85).toFixed(3) + ")";
        ctx.font = Math.round(clamp(80 * pts[0].k, 10, 26)) + "px 'DM Mono', ui-monospace, monospace";
        ctx.textAlign = "center"; ctx.textBaseline = "bottom";
        ctx.fillText(g.label, (pts[0].x + pts[1].x) / 2, Math.min(pts[0].y, pts[1].y) - 10);
      }
    }
  }

  function drawStreams() {
    for (var i = 0; i < world.streams.length; i++) {
      var s = world.streams[i];
      var startZ = Math.max(s.z0, cam.z + 140);
      if (startZ >= s.z1) continue;
      var a = project(s.x, s.y, startZ), b = project(s.x, s.y, s.z1);
      if (!a || !b) continue;
      var f = fog(Math.min(a.z, b.z));
      if (f <= 0.01) continue;
      ctx.strokeStyle = "rgba(96,140,255," + (f * 0.45).toFixed(3) + ")";
      ctx.lineWidth = 1.2;
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
      for (var k = 0; k < 3; k++) {
        var t = ((clock * s.speed / (s.z1 - s.z0)) + s.offset + k / 3) % 1;
        var p = project(s.x, s.y, lerp(s.z0, s.z1, t));
        if (!p || p.z > FAR) continue;
        var size = clamp(28 * p.k, 2, 13);
        ctx.fillStyle = "rgba(160,196,255," + (fog(p.z) * 0.9).toFixed(3) + ")";
        ctx.fillRect(p.x - size / 2, p.y - size / 2, size, size);
      }
      if (s.label && a.k > 0.25 && f > 0.25) {
        ctx.fillStyle = "rgba(126,160,240," + (f * 0.7).toFixed(3) + ")";
        ctx.font = Math.round(clamp(40 * a.k, 9, 20)) + "px 'DM Mono', ui-monospace, monospace";
        ctx.textAlign = "left"; ctx.textBaseline = "middle";
        ctx.fillText(s.label, a.x + 12, a.y);
      }
    }
  }

  function drawCore() {
    var core = world.core;
    var dist = core.z - cam.z;
    if (dist > FAR + 900 || dist < -400) return;
    var appear = clamp((progress - 0.6) / 0.25, 0, 1);
    var spin = clock * 0.32, tilt = 0.42;
    var ca = Math.cos(spin), sa = Math.sin(spin), ct = Math.cos(tilt), st = Math.sin(tilt);
    var r = core.radius * (0.5 + 0.5 * smooth(appear));
    var pts = core.verts.map(function (v) {
      var x = v[0] * r, y = v[1] * r, z = v[2] * r;
      var x1 = x * ca - z * sa, z1 = x * sa + z * ca;
      var y1 = y * ct - z1 * st, z2 = y * st + z1 * ct;
      return project(core.x + x1, core.y + y1, core.z + z2);
    });
    var f = clamp(1 - dist / (FAR + 600), 0, 1);
    var center = project(core.x, core.y, core.z);
    if (center) {
      var halo = ctx.createRadialGradient(center.x, center.y, 0, center.x, center.y, Math.max(60, r * center.k * 3.2));
      halo.addColorStop(0, "rgba(79,124,255," + (0.3 * f).toFixed(3) + ")");
      halo.addColorStop(1, "rgba(79,124,255,0)");
      ctx.fillStyle = halo;
      ctx.fillRect(0, 0, W, H);
    }
    ctx.lineWidth = 1.3;
    for (var i = 0; i < core.edges.length; i++) {
      var a = pts[core.edges[i][0]], b = pts[core.edges[i][1]];
      if (!a || !b) continue;
      ctx.strokeStyle = "rgba(142,176,255," + (f * 0.7).toFixed(3) + ")";
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
    }
    for (var v = 0; v < pts.length; v++) {
      if (!pts[v]) continue;
      var s = Math.max(2, 16 * pts[v].k);
      ctx.fillStyle = "rgba(200,220,255," + (f * 0.85).toFixed(3) + ")";
      ctx.fillRect(pts[v].x - s / 2, pts[v].y - s / 2, s, s);
    }
    if (center && center.k > 0.05) {
      ctx.fillStyle = "rgba(226,236,255," + (f * appear * 0.9).toFixed(3) + ")";
      ctx.font = "700 " + Math.round(clamp(200 * center.k, 16, 128)) + "px 'Manrope', 'Pretendard', sans-serif";
      ctx.textAlign = "center"; ctx.textBaseline = "middle";
      ctx.fillText("ERP", center.x, center.y);
    }
  }

  function render() {
    updateCamera(progress);
    ctx.clearRect(0, 0, W, H);
    drawGrid();
    drawDust();
    drawShards();
    drawGates();
    drawStreams();
    drawCore();
  }

  /* ── 스크롤 · 리사이즈 · 루프 ─────────────────────────────── */
  function readScroll() {
    var travel = Math.max(document.documentElement.scrollHeight - window.innerHeight, 1);
    target = clamp(window.scrollY / travel, 0, 1);
    needsFrame = true;
  }

  function resize() {
    DPR = Math.min(window.devicePixelRatio || 1, 2);
    W = window.innerWidth; H = window.innerHeight;
    canvas.width = Math.round(W * DPR); canvas.height = Math.round(H * DPR);
    canvas.style.width = W + "px"; canvas.style.height = H + "px";
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    focal = clamp(Math.max(W, H) * 0.82, 620, 1500);
    buildWorld();
    buildPath();
    readScroll();
    progress = target;
    needsFrame = true;
  }

  var lastTime = 0;
  function frame(now) {
    var dt = lastTime ? Math.min((now - lastTime) / 1000, 0.05) : 0.016;
    lastTime = now;
    if (!reduced) clock = now / 1000;
    var diff = target - progress;
    if (Math.abs(diff) > 0.00005) { progress += diff * Math.min(dt * 7.5, 1); needsFrame = true; }
    else progress = target;
    if (needsFrame || !reduced) { render(); needsFrame = false; }
    requestAnimationFrame(frame);
  }

  window.addEventListener("scroll", readScroll, { passive: true });
  window.addEventListener("resize", function () { resize(); });
  /* 지연 로드 이미지가 들어오며 문서 높이가 변하면 경로를 다시 잰다 */
  if (window.ResizeObserver) {
    var ro = new ResizeObserver(function () { buildPath(); readScroll(); });
    ro.observe(document.body);
  }
  resize();
  requestAnimationFrame(frame);
})();
