// 장비 앞면 무늬. 사진이나 제조사 도면이 아니라 캔버스에 직접 그린 일반적인 모양이다.
import * as THREE from 'three';

function tex(w, h, draw, repeat) {
  const c = document.createElement('canvas'); c.width = w; c.height = h; draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 16;
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}
function honeycomb(g, x, y, w, h, r, color) {
  g.save(); g.beginPath(); g.rect(x, y, w, h); g.clip(); g.fillStyle = color;
  const dx = r * 2.1, dy = r * 1.82;
  for (let j = 0, cy = y + r; cy < y + h + r; cy += dy, j++) for (let cx = x + (j % 2 ? dx / 2 : 0); cx < x + w + r; cx += dx) {
    g.beginPath(); for (let k = 0; k < 6; k++) g.lineTo(cx + r * 0.86 * Math.sin(k * Math.PI / 3), cy + r * 0.86 * Math.cos(k * Math.PI / 3)); g.fill();
  }
  g.restore();
}
const dot = (g, x, y, r, c) => { g.fillStyle = c; g.beginPath(); g.arc(x, y, r, 0, 7); g.fill(); };
function ears(g, w, h) {   // 랙 고정 귀와 나사
  for (const x of [0, w - 44]) {
    g.fillStyle = '#4a6179'; g.fillRect(x, 0, 44, h); g.fillStyle = '#22344a'; g.fillRect(x ? x : 42, 0, 2, h);
    for (const y of h > 150 ? [h * 0.2, h * 0.8] : [h * 0.5]) { dot(g, x + 22, y, 12, '#d2dde8'); dot(g, x + 22, y, 6, '#8396a9'); }
  }
}
export function serverFront(n, { bg, tag, sub, aspect, bayFrom, bayTo }) {
  const W = 2048;
  return tex(W, Math.round(W / aspect), (g, w, h) => {
    g.fillStyle = bg; g.fillRect(0, 0, w, h);
    const x0 = w * bayFrom, x1 = w * bayTo, vx = (bayTo > bayFrom ? x1 : x0) + 24, ve = w - 150;
    if (bayTo > bayFrom) { g.fillStyle = '#1c2b3a'; g.fillRect(x0 - 6, h * 0.03, x1 - x0 + 12, h * 0.94); }
    if (ve - vx > 60) honeycomb(g, vx, h * 0.12, ve - vx, h * 0.76, 13, '#18344a');
    // 오른쪽: 전원 단추, USB, 상태등
    dot(g, w - 96, h * 0.32, 17, '#b4c4d3'); dot(g, w - 96, h * 0.32, 11, '#2a3d50'); dot(g, w - 96, h * 0.32, 5, '#59e08a');
    g.fillStyle = '#24374a'; g.fillRect(w - 118, h * 0.62, 44, 16); g.fillStyle = '#d5dadc'; g.fillRect(w - 114, h * 0.62 + 9, 36, 4);
    ears(g, w, h);
    if (tag) { g.fillStyle = tag; g.fillRect(52, h * 0.1, 16, h * 0.8); }
    // 이름표 스티커
    const lx = 84, lw = Math.max(200, x0 - 108), fs = Math.min(92, h * (sub ? 0.34 : 0.6));
    g.fillStyle = '#e9edee'; g.fillRect(lx, h * 0.12, lw, h * 0.76);
    g.fillStyle = '#15191b'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.font = `700 ${fs}px system-ui, sans-serif`;
    g.fillText(n.id, lx + lw / 2, h * (sub ? 0.36 : 0.51), lw - 20);
    if (sub) { g.font = `600 ${fs * 0.82}px system-ui, sans-serif`; g.fillStyle = '#1f5f86'; g.fillText(sub, lx + lw / 2, h * 0.69, lw - 20); }
    g.strokeStyle = 'rgba(255,255,255,.14)'; g.lineWidth = 4; g.beginPath(); g.moveTo(0, 2); g.lineTo(w, 2); g.stroke();
  });
}
export function switchFront(n) {
  return tex(2048, 188, (g, w, h) => {
    g.fillStyle = '#40566e'; g.fillRect(0, 0, w, h); ears(g, w, h);
    g.fillStyle = '#e9edee'; g.fillRect(64, h * 0.2, 190, h * 0.6); g.fillStyle = '#15191b'; g.font = '700 70px system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(n.id, 159, h * 0.52, 176);
    for (let i = 0; i < 24; i++) for (let j = 0; j < 2; j++) {   // SFP 48포트
      const x = 290 + i * 54 + Math.floor(i / 6) * 14, y = 26 + j * 74;
      g.fillStyle = '#a9bccd'; g.fillRect(x, y, 48, 56); g.fillStyle = '#1c2b3a'; g.fillRect(x + 5, y + 6, 38, 44);
      if ((i * 7 + j * 3) % 5) dot(g, x + 24, j ? y - 9 : y + 65, 4, '#59e08a');
    }
    for (let i = 0; i < 6; i++) { const x = 1650 + (i % 3) * 104, y = 26 + Math.floor(i / 3) * 74; g.fillStyle = '#a9bccd'; g.fillRect(x, y, 94, 56); g.fillStyle = '#1c2b3a'; g.fillRect(x + 6, y + 6, 82, 44); }
  });
}
// 2.5인치 드라이브 트레이: 타공, 손잡이, 상태등
export function driveFront(color) {
  return tex(96, 384, (g, w, h) => {
    g.fillStyle = color || '#4d647c'; g.fillRect(0, 0, w, h);
    g.fillStyle = 'rgba(255,255,255,.22)'; g.fillRect(0, 0, 5, h); g.fillStyle = 'rgba(0,0,0,.35)'; g.fillRect(w - 5, 0, 5, h);
    honeycomb(g, 14, 96, w - 28, 180, 8, color ? 'rgba(0,0,0,.42)' : '#24374a');
    g.fillStyle = color ? 'rgba(255,255,255,.35)' : '#a6b8ca'; g.fillRect(14, 292, w - 28, 66);
    g.fillStyle = 'rgba(0,0,0,.55)'; g.fillRect(24, 302, w - 48, 14);
    g.fillStyle = '#22344a'; g.fillRect(14, 18, w - 28, 62);
    dot(g, 34, 49, 11, color ? '#ffffff' : '#59e08a'); dot(g, 64, 49, 11, color ? '#4d647c' : '#4aa3e0');
  });
}
export function railTexture(units, side) {
  const u = 48;
  return tex(80, units * u, (g, w, h) => {
    g.fillStyle = '#4d647c'; g.fillRect(0, 0, w, h);
    for (let i = 0; i < units; i++) {
      const y = i * u;
      g.fillStyle = '#1c2b3a'; for (const k of [0.17, 0.5, 0.83]) g.fillRect(side < 0 ? 52 : 14, y + u * k - 6, 13, 12);
      g.fillStyle = '#d6dcde'; g.font = '600 24px system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(units - i, side < 0 ? 25 : 54, y + u / 2);
      g.fillStyle = 'rgba(255,255,255,.18)'; g.fillRect(0, y, w, 1.5);
    }
  });
}
export function doorTexture() {
  return tex(64, 64, (g, w, h) => { g.fillStyle = 'rgba(58,79,102,1)'; g.fillRect(0, 0, w, h); g.globalCompositeOperation = 'destination-out'; for (const [x, y] of [[16, 16], [48, 48]]) dot(g, x, y, 14.5, '#000'); }, true);
}
// VM 받침 앞면: 역할 이름과 CPU, 메모리 사용률 게이지. 세로 눈금이 권장 사용률이다
export function vmFront(v, aspect, target, stateColor) {
  const H = 384;
  return tex(Math.round(H * aspect), H, (g, w, h) => {
    const m = 26, on = v.measured;
    g.textBaseline = 'middle'; g.textAlign = 'left';
    dot(g, m + 13, 48, 13, stateColor);
    g.fillStyle = '#1d3147'; g.font = '700 58px system-ui, sans-serif'; g.fillText(v.role || v.id, m + 42, 50, w - m * 2 - 42);
    [['CPU', v.cpuPct], ['MEM', v.memPct]].forEach(([name, pct], i) => {
      const y = 100 + i * 122, low = on && pct < target, bw = w - m * 2;
      g.fillStyle = '#4a5f74'; g.font = '600 50px system-ui, sans-serif'; g.textAlign = 'left'; g.fillText(name, m, y + 28);
      g.fillStyle = !on ? '#8093a6' : low ? '#a86400' : '#1f7d50'; g.font = '700 56px system-ui, sans-serif'; g.textAlign = 'right'; g.fillText(on ? `${Math.round(pct)}%` : '-', w - m, y + 28);
      g.fillStyle = '#cfdbe6'; g.fillRect(m, y + 62, bw, 34);
      if (on) { g.fillStyle = low ? '#f0a21c' : '#35ad74'; g.fillRect(m, y + 62, bw * Math.min(100, Math.max(0, pct)) / 100, 34); }
      g.fillStyle = '#1d3147'; g.fillRect(m + bw * target / 100 - 3, y + 54, 6, 50);
    });
  });
}
// 일꾼 로봇의 얼굴 화면: work(권장 이상 사용), idle(권장 미만), sleep(꺼짐)
export function botFace(mood) {
  return tex(256, 176, (g, w, h) => {
    g.clearRect(0, 0, w, h); g.fillStyle = '#24405e'; g.beginPath(); g.roundRect(4, 4, w - 8, h - 8, 62); g.fill();
    g.strokeStyle = g.fillStyle = mood === 'sleep' ? '#8fa9c2' : '#8ff0dc'; g.lineWidth = 13; g.lineCap = 'round';
    for (const x of [84, 172]) {
      if (mood === 'work') { g.beginPath(); g.roundRect(x - 15, 46, 30, 52, 15); g.fill(); }
      else if (mood === 'idle') { g.beginPath(); g.arc(x, 74, 19, 0, Math.PI); g.fill(); g.beginPath(); g.moveTo(x - 22, 72); g.lineTo(x + 22, 72); g.stroke(); }
      else { g.beginPath(); g.arc(x, 64, 19, 0.15 * Math.PI, 0.85 * Math.PI); g.stroke(); }
    }
    g.lineWidth = 10; g.beginPath();
    if (mood === 'work') g.arc(128, 112, 20, 0.1 * Math.PI, 0.9 * Math.PI); else { g.moveTo(116, 130); g.lineTo(140, 130); }
    g.stroke();
  });
}
