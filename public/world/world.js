/*
 * Bottle — 3D Scroll World
 *
 * 스크롤이 곧 카메라의 재생 위치다. 페이지를 내리면 카메라가 z축을 따라
 * 장면 속으로 날아 들어가고, 각 구간에 배치된 오브젝트가 시야를 통과한다.
 * 사전 렌더 영상 대신 캔버스에서 매 프레임 3D 투영을 직접 계산한다.
 */
(function () {
  "use strict";

  var canvas = document.getElementById("worldCanvas");
  if (!canvas) return;
  var ctx = canvas.getContext("2d", { alpha: false });
  var stageEl = document.querySelector(".world-stage");
  var trackEl = document.getElementById("world");
  var sceneEls = Array.prototype.slice.call(document.querySelectorAll(".scene"));
  var barEl = document.querySelector(".hud-bar i");
  var stepEl = document.querySelector(".hud-step");
  var hintEl = document.querySelector(".hud-hint");
  var reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  /* ── 카메라 경로 ─────────────────────────────────────────────
     스크롤 진행도(0~1)를 z 좌표로 매핑한다. 구간마다 도달 지점을
     지정해 장면 앞에서 감속하고 사이 구간에서 가속하도록 만든다. */
  var PATH = [
    [0.0, 0],
    [0.14, 850],
    [0.34, 2750],
    [0.56, 5250],
    [0.78, 7250],
    [1.0, 8950]
  ];
  var FAR = 3400;

  /* 장면별 카피 노출 구간 */
  var RANGES = [
    [0.0, 0.13],
    [0.17, 0.33],
    [0.38, 0.55],
    [0.6, 0.76],
    [0.82, 1.0]
  ];

  var SHARD_LABELS = [
    "엑셀 재고표", "수기 장부", "카톡 주문", "메일 견적",
    "종이 전표", "FAX 발주", "담당자 메모", "중복 입력",
    "누락된 단가", "지난달 마감", "거래처 명함", "주문 취소분"
  ];
  var GATE_LABELS = [
    "재고 · 생산", "구매 · 발주", "영업 · 정산", "회계 연동", "커스텀 개발"
  ];
  var STREAM_LABELS = ["AUTO", "SYNC", "ALERT", "REPORT"];

  var W = 0, H = 0, DPR = 1, focal = 900;
  var world = null;
  var progress = 0, target = 0, clock = 0;
  var needsFrame = true;

  /* ── 결정적 난수 ──────────────────────────────────────────── */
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
    var rand = seeded(20260725);
    var density = clamp(W / 1280, 0.45, 1);
    var dust = [];
    var dustCount = Math.round(760 * density);
    for (var i = 0; i < dustCount; i++) {
      dust.push({
        x: (rand() - 0.5) * 4200,
        y: (rand() - 0.5) * 2400,
        z: rand() * 9600,
        s: 0.6 + rand() * 1.9,
        p: rand() * 6.28
      });
    }

    /* 흩어진 데이터 조각 — 회전하는 사각 패널 */
    var shards = [];
    for (var j = 0; j < SHARD_LABELS.length; j++) {
      var side = j % 2 ? 1 : -1;
      shards.push({
        x: side * (240 + rand() * 620),
        y: (rand() - 0.5) * 900,
        z: 1050 + j * 190 + rand() * 90,
        w: 210 + rand() * 90,
        h: 118 + rand() * 40,
        spin: 0.16 + rand() * 0.3,
        tilt: rand() * 6.28,
        label: SHARD_LABELS[j]
      });
    }

    /* 수렴 게이트 — 통과하는 사각 프레임 */
    var gates = [];
    for (var g = 0; g < 16; g++) {
      gates.push({
        z: 3050 + g * 190,
        r: 340 - g * 5,
        roll: g * 0.17,
        label: g % 3 === 1 ? GATE_LABELS[((g - 1) / 3) | 0] : null
      });
    }

    /* 자동화 파이프라인 — z축을 따라 흐르는 데이터 라인 */
    var streams = [];
    for (var s = 0; s < 14; s++) {
      var ang = (s / 14) * 6.28 + 0.3;
      var rad = 260 + (s % 4) * 120;
      streams.push({
        x: Math.cos(ang) * rad,
        y: Math.sin(ang) * rad * 0.62,
        z0: 5200,
        z1: 8400,
        speed: 900 + (s % 4) * 260,
        offset: rand(),
        label: s % 4 === 0 ? STREAM_LABELS[(s / 4) | 0] : null
      });
    }

    /* 도착 지점의 코어 — 정이십면체 와이어프레임 */
    var t = (1 + Math.sqrt(5)) / 2;
    var raw = [
      [-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0],
      [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t],
      [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]
    ];
    var verts = raw.map(function (v) {
      var len = Math.hypot(v[0], v[1], v[2]);
      return [v[0] / len, v[1] / len, v[2] / len];
    });
    var edges = [];
    for (var a = 0; a < verts.length; a++) {
      for (var b = a + 1; b < verts.length; b++) {
        var d = Math.hypot(
          verts[a][0] - verts[b][0],
          verts[a][1] - verts[b][1],
          verts[a][2] - verts[b][2]
        );
        if (d < 1.2) edges.push([a, b]);
      }
    }

    world = {
      dust: dust,
      shards: shards,
      gates: gates,
      streams: streams,
      /* 넓은 화면에서는 카피가 왼쪽에 놓이므로 코어를 오른쪽으로,
         좁은 화면에서는 카피가 위쪽을 쓰므로 코어를 아래로 밀어 겹침을 피한다 */
      core: {
        x: W < 760 ? 40 : 560,
        y: W < 760 ? 320 : -20,
        z: 10450,
        radius: W < 760 ? 300 : 430,
        verts: verts,
        edges: edges
      }
    };
  }

  /* ── 카메라 ──────────────────────────────────────────────── */
  function cameraAt(p) {
    var z = 0;
    for (var i = 1; i < PATH.length; i++) {
      if (p <= PATH[i][0] || i === PATH.length - 1) {
        var a = PATH[i - 1], b = PATH[i];
        var k = clamp((p - a[0]) / (b[0] - a[0]), 0, 1);
        z = lerp(a[1], b[1], smooth(k));
        break;
      }
    }
    var sway = Math.sin(p * 5.6) * 210 * (1 - p * 0.55);
    var rise = Math.sin(p * 4.1 + 1.1) * 105 - p * 40;
    return {
      x: sway,
      y: rise,
      z: z,
      yaw: -Math.cos(p * 5.6) * 0.085,
      pitch: Math.cos(p * 4.1 + 1.1) * 0.05,
      roll: Math.sin(p * 3.4) * 0.055
    };
  }

  var cam = cameraAt(0);

  function project(x, y, z) {
    var dx = x - cam.x, dy = y - cam.y, dz = z - cam.z;
    var cy = Math.cos(cam.yaw), sy = Math.sin(cam.yaw);
    var x1 = dx * cy - dz * sy;
    var z1 = dx * sy + dz * cy;
    var cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch);
    var y1 = dy * cp - z1 * sp;
    var z2 = dy * sp + z1 * cp;
    if (z2 < 60) return null;
    var cr = Math.cos(cam.roll), sr = Math.sin(cam.roll);
    var x2 = x1 * cr - y1 * sr;
    var y2 = x1 * sr + y1 * cr;
    var k = focal / z2;
    return { x: W / 2 + x2 * k, y: H / 2 + y2 * k, k: k, z: z2 };
  }

  function fog(z) {
    return clamp(1 - z / FAR, 0, 1);
  }

  /* ── 그리기 ──────────────────────────────────────────────── */
  function drawBackground() {
    var g = ctx.createRadialGradient(W / 2, H * 0.5, 0, W / 2, H * 0.5, Math.max(W, H) * 0.78);
    var heat = clamp((progress - 0.55) / 0.45, 0, 1);
    g.addColorStop(0, "rgba(" + (18 + heat * 26) + "," + (32 + heat * 44) + "," + (86 + heat * 96) + ",1)");
    g.addColorStop(0.45, "#080d1c");
    g.addColorStop(1, "#04060d");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
  }

  function drawGrid() {
    var step = 420;
    var startZ = Math.floor(cam.z / step) * step;
    var alpha = 0.9 - clamp((progress - 0.6) / 0.3, 0, 1) * 0.75;
    if (alpha <= 0.02) return;
    ctx.lineWidth = 1;
    for (var yi = 0; yi < 2; yi++) {
      var gy = yi === 0 ? 640 : -640;
      for (var i = 0; i < 10; i++) {
        var z = startZ + i * step;
        var a = project(-2600, gy, z), b = project(2600, gy, z);
        if (!a || !b) continue;
        ctx.strokeStyle = "rgba(79,124,255," + (fog(a.z) * 0.2 * alpha).toFixed(3) + ")";
        ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
      }
      for (var xi = -6; xi <= 6; xi++) {
        var p1 = project(xi * step, gy, startZ);
        var p2 = project(xi * step, gy, startZ + 9 * step);
        if (!p1 || !p2) continue;
        ctx.strokeStyle = "rgba(79,124,255," + (0.1 * alpha).toFixed(3) + ")";
        ctx.beginPath(); ctx.moveTo(p1.x, p1.y); ctx.lineTo(p2.x, p2.y); ctx.stroke();
      }
    }
  }

  function drawDust() {
    var list = world.dust;
    for (var i = 0; i < list.length; i++) {
      var d = list[i];
      var z = d.z;
      /* 카메라 뒤로 지나간 먼지는 앞쪽으로 되돌려 무한한 필드처럼 보이게 한다 */
      var span = 9600;
      while (z < cam.z - 200) z += span;
      while (z > cam.z + span) z -= span;
      var p = project(d.x, d.y, z);
      if (!p || p.z > FAR) continue;
      var f = fog(p.z);
      var twinkle = 0.55 + 0.45 * Math.sin(clock * 1.4 + d.p);
      ctx.fillStyle = "rgba(150,185,255," + (f * f * twinkle * 0.85).toFixed(3) + ")";
      var r = clamp(d.s * p.k * 2.6, 0.5, 3.6);
      ctx.fillRect(p.x, p.y, r, r);
    }
  }

  function quad(pts, stroke, fill, lw) {
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (var i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
    ctx.closePath();
    if (fill) { ctx.fillStyle = fill; ctx.fill(); }
    if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = lw || 1; ctx.stroke(); }
  }

  function drawShards() {
    var list = world.shards;
    /* 진행도 후반에는 조각들이 중심축으로 빨려 들어가며 정렬된다 */
    var pull = clamp((progress - 0.34) / 0.16, 0, 1);
    for (var i = 0; i < list.length; i++) {
      var s = list[i];
      var ang = s.tilt + clock * s.spin;
      var cx = lerp(s.x, s.x * 0.12, smooth(pull));
      var cy = lerp(s.y, s.y * 0.12, smooth(pull));
      var ca = Math.cos(ang), sa = Math.sin(ang);
      var hw = s.w / 2, hh = s.h / 2;
      var corners = [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]];
      var pts = [];
      var ok = true;
      for (var c = 0; c < 4; c++) {
        var lx = corners[c][0], ly = corners[c][1];
        var p = project(cx + lx * ca, cy + ly, s.z + lx * sa);
        if (!p) { ok = false; break; }
        pts.push(p);
      }
      if (!ok) continue;
      var depth = pts[0].z;
      if (depth > FAR) continue;
      var f = fog(depth);
      var tone = lerp(0.35, 1, pull);
      quad(
        pts,
        "rgba(" + Math.round(lerp(120, 121, tone)) + "," + Math.round(lerp(134, 161, tone)) + ",255," + (f * 0.55).toFixed(3) + ")",
        "rgba(" + Math.round(lerp(14, 20, tone)) + "," + Math.round(lerp(20, 38, tone)) + "," + Math.round(lerp(36, 82, tone)) + "," + (f * 0.7).toFixed(3) + ")",
        1
      );
      var scale = pts[0].k;
      if (scale > 0.22 && f > 0.2 && Math.abs(sa) < 0.86) {
        var mx = (pts[0].x + pts[2].x) / 2;
        var my = (pts[0].y + pts[2].y) / 2;
        ctx.fillStyle = "rgba(200,218,255," + (f * 0.82).toFixed(3) + ")";
        ctx.font = Math.round(clamp(26 * scale, 11, 24)) + "px 'Pretendard', system-ui, sans-serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(s.label, mx, my);
      }
    }
  }

  function drawGates() {
    var list = world.gates;
    for (var i = 0; i < list.length; i++) {
      var g = list[i];
      if (g.z < cam.z - 40 || g.z - cam.z > FAR) continue;
      var roll = g.roll + clock * 0.08;
      var ca = Math.cos(roll), sa = Math.sin(roll);
      var pts = [];
      var ok = true;
      var corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
      for (var c = 0; c < 4; c++) {
        var lx = corners[c][0] * g.r, ly = corners[c][1] * g.r;
        var p = project(lx * ca - ly * sa, lx * sa + ly * ca, g.z);
        if (!p) { ok = false; break; }
        pts.push(p);
      }
      if (!ok) continue;
      var f = fog(pts[0].z);
      var glow = 0.35 + 0.35 * Math.sin(clock * 1.2 - i * 0.6);
      quad(pts, "rgba(126,166,255," + (f * (0.45 + glow * 0.45)).toFixed(3) + ")", null, 1.4);
      quad(
        pts.map(function (p) {
          return { x: W / 2 + (p.x - W / 2) * 0.9, y: H / 2 + (p.y - H / 2) * 0.9 };
        }),
        "rgba(79,124,255," + (f * 0.22).toFixed(3) + ")",
        null,
        1
      );
      if (g.label && pts[0].k > 0.16 && pts[0].k < 0.6 && f > 0.25) {
        ctx.fillStyle = "rgba(150,182,255," + (f * 0.9).toFixed(3) + ")";
        ctx.font = Math.round(clamp(80 * pts[0].k, 10, 26)) + "px 'DM Mono', ui-monospace, monospace";
        ctx.textAlign = "center";
        ctx.textBaseline = "bottom";
        ctx.fillText(g.label, (pts[0].x + pts[1].x) / 2, Math.min(pts[0].y, pts[1].y) - 10);
      }
    }
  }

  function drawStreams() {
    var list = world.streams;
    for (var i = 0; i < list.length; i++) {
      var s = list[i];
      /* 카메라가 라인의 시작점을 지나쳐도 앞쪽 구간은 계속 보이도록 시작 z를 끌어올린다 */
      var startZ = Math.max(s.z0, cam.z + 140);
      if (startZ >= s.z1) continue;
      var a = project(s.x, s.y, startZ);
      var b = project(s.x, s.y, s.z1);
      if (!a || !b) continue;
      var f = fog(Math.min(a.z, b.z));
      if (f <= 0.01) continue;
      ctx.strokeStyle = "rgba(96,140,255," + (f * 0.5).toFixed(3) + ")";
      ctx.lineWidth = 1.2;
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();

      for (var k = 0; k < 3; k++) {
        var t = ((clock * s.speed / (s.z1 - s.z0)) + s.offset + k / 3) % 1;
        var pz = lerp(s.z0, s.z1, t);
        var p = project(s.x, s.y, pz);
        if (!p || p.z > FAR) continue;
        var pf = fog(p.z);
        var size = clamp(28 * p.k, 2, 13);
        ctx.fillStyle = "rgba(160,196,255," + (pf * 0.95).toFixed(3) + ")";
        ctx.fillRect(p.x - size / 2, p.y - size / 2, size, size);
      }
      if (s.label && a.k > 0.25 && f > 0.25) {
        ctx.fillStyle = "rgba(126,160,240," + (f * 0.75).toFixed(3) + ")";
        ctx.font = Math.round(clamp(40 * a.k, 9, 20)) + "px 'DM Mono', ui-monospace, monospace";
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        ctx.fillText(s.label, a.x + 12, a.y);
      }
    }
  }

  function drawCore() {
    var core = world.core;
    var dist = core.z - cam.z;
    if (dist > FAR + 900 || dist < -400) return;
    var appear = clamp((progress - 0.6) / 0.25, 0, 1);
    var spin = clock * 0.32;
    var ca = Math.cos(spin), sa = Math.sin(spin);
    var tilt = 0.42;
    var ct = Math.cos(tilt), st = Math.sin(tilt);
    var r = core.radius * (0.5 + 0.5 * smooth(appear));
    var pts = core.verts.map(function (v) {
      var x = v[0] * r, y = v[1] * r, z = v[2] * r;
      var x1 = x * ca - z * sa, z1 = x * sa + z * ca;
      var y1 = y * ct - z1 * st, z2 = y * st + z1 * ct;
      return project(core.x + x1, core.y + y1, core.z + z2);
    });
    var f = clamp(1 - dist / (FAR + 600), 0, 1);

    ctx.save();
    var center = project(core.x, core.y, core.z);
    if (center) {
      var halo = ctx.createRadialGradient(center.x, center.y, 0, center.x, center.y, Math.max(60, r * center.k * 3.4));
      halo.addColorStop(0, "rgba(79,124,255," + (0.34 * f).toFixed(3) + ")");
      halo.addColorStop(1, "rgba(79,124,255,0)");
      ctx.fillStyle = halo;
      ctx.fillRect(0, 0, W, H);
    }
    ctx.lineWidth = 1.3;
    for (var i = 0; i < core.edges.length; i++) {
      var a = pts[core.edges[i][0]], b = pts[core.edges[i][1]];
      if (!a || !b) continue;
      ctx.strokeStyle = "rgba(142,176,255," + (f * 0.75).toFixed(3) + ")";
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
    }
    for (var v = 0; v < pts.length; v++) {
      if (!pts[v]) continue;
      var s = Math.max(2, 16 * pts[v].k);
      ctx.fillStyle = "rgba(200,220,255," + (f * 0.9).toFixed(3) + ")";
      ctx.fillRect(pts[v].x - s / 2, pts[v].y - s / 2, s, s);
    }
    if (center && center.k > 0.05) {
      ctx.fillStyle = "rgba(226,236,255," + (f * appear).toFixed(3) + ")";
      ctx.font = "700 " + Math.round(clamp(200 * center.k, 16, 132)) + "px 'Manrope', 'Pretendard', sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("ERP", center.x, center.y);
    }
    ctx.restore();
  }

  function render() {
    cam = cameraAt(progress);
    drawBackground();
    drawGrid();
    drawDust();
    drawShards();
    drawGates();
    drawStreams();
    drawCore();
  }

  /* ── 카피 오버레이 ────────────────────────────────────────── */
  function updateCopy() {
    var active = 0;
    for (var i = 0; i < sceneEls.length; i++) {
      var r = RANGES[i];
      var span = r[1] - r[0];
      var local = (progress - r[0]) / span;
      var op = 0;
      if (local >= -0.35 && local <= 1.35) {
        var fadeIn = i === 0 ? 1 : clamp(local / 0.28, 0, 1);
        var fadeOut = i === sceneEls.length - 1 ? 1 : clamp((1 - local) / 0.28, 0, 1);
        op = clamp(Math.min(fadeIn, fadeOut), 0, 1);
      }
      var el = sceneEls[i];
      el.style.opacity = op.toFixed(3);
      el.style.transform = "translate3d(0," + ((1 - op) * 34).toFixed(1) + "px,0)";
      el.style.visibility = op < 0.01 ? "hidden" : "visible";
      if (op > 0.4) active = i;
    }
    if (barEl) barEl.style.transform = "scaleX(" + progress.toFixed(4) + ")";
    if (stepEl) stepEl.textContent = String(active + 1).padStart(2, "0") + " / " + String(sceneEls.length).padStart(2, "0");
    if (hintEl) hintEl.style.opacity = progress > 0.02 ? "0" : "1";
  }

  /* ── 스크롤 · 리사이즈 · 루프 ─────────────────────────────── */
  function readScroll() {
    if (!trackEl || !stageEl) return;
    var rect = trackEl.getBoundingClientRect();
    var travel = trackEl.offsetHeight - stageEl.offsetHeight;
    target = travel > 0 ? clamp(-rect.top / travel, 0, 1) : 0;
    needsFrame = true;
  }

  function resize() {
    DPR = Math.min(window.devicePixelRatio || 1, 2);
    W = canvas.clientWidth;
    H = canvas.clientHeight;
    canvas.width = Math.round(W * DPR);
    canvas.height = Math.round(H * DPR);
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    focal = clamp(Math.max(W, H) * 0.82, 620, 1500);
    buildWorld();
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
    if (Math.abs(diff) > 0.00005) {
      progress += diff * Math.min(dt * 7.5, 1);
      needsFrame = true;
    } else {
      progress = target;
    }
    if (needsFrame || !reduced) {
      render();
      updateCopy();
      needsFrame = false;
    }
    requestAnimationFrame(frame);
  }

  window.addEventListener("scroll", readScroll, { passive: true });
  window.addEventListener("resize", resize);
  resize();
  updateCopy();
  requestAnimationFrame(frame);
})();
