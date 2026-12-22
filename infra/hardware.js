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
    g.fillStyle = '#34393c'; g.fillRect(x, 0, 44, h); g.fillStyle = '#0c0e0f'; g.fillRect(x ? x : 42, 0, 2, h);
    for (const y of h > 150 ? [h * 0.2, h * 0.8] : [h * 0.5]) { dot(g, x + 22, y, 12, '#a7afb2'); dot(g, x + 22, y, 6, '#575f62'); }
  }
}
export function serverFront(n, { bg, tag, sub, aspect, bayFrom, bayTo }) {
  const W = 2048;
  return tex(W, Math.round(W / aspect), (g, w, h) => {
    g.fillStyle = bg; g.fillRect(0, 0, w, h);
    const x0 = w * bayFrom, x1 = w * bayTo, vx = (bayTo > bayFrom ? x1 : x0) + 24, ve = w - 150;
    if (bayTo > bayFrom) { g.fillStyle = '#07090a'; g.fillRect(x0 - 6, h * 0.03, x1 - x0 + 12, h * 0.94); }
    if (ve - vx > 60) honeycomb(g, vx, h * 0.12, ve - vx, h * 0.76, 13, '#050708');
    // 오른쪽: 전원 단추, USB, 상태등
    dot(g, w - 96, h * 0.32, 17, '#6d767a'); dot(g, w - 96, h * 0.32, 11, '#1b1f21'); dot(g, w - 96, h * 0.32, 5, '#59e08a');
    g.fillStyle = '#0a0c0d'; g.fillRect(w - 118, h * 0.62, 44, 16); g.fillStyle = '#d5dadc'; g.fillRect(w - 114, h * 0.62 + 9, 36, 4);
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
    g.fillStyle = '#2b3134'; g.fillRect(0, 0, w, h); ears(g, w, h);
    g.fillStyle = '#e9edee'; g.fillRect(64, h * 0.2, 190, h * 0.6); g.fillStyle = '#15191b'; g.font = '700 70px system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(n.id, 159, h * 0.52, 176);
    for (let i = 0; i < 24; i++) for (let j = 0; j < 2; j++) {   // SFP 48포트
      const x = 290 + i * 54 + Math.floor(i / 6) * 14, y = 26 + j * 74;
      g.fillStyle = '#8b9497'; g.fillRect(x, y, 48, 56); g.fillStyle = '#07090a'; g.fillRect(x + 5, y + 6, 38, 44);
      if ((i * 7 + j * 3) % 5) dot(g, x + 24, j ? y - 9 : y + 65, 4, '#59e08a');
    }
    for (let i = 0; i < 6; i++) { const x = 1650 + (i % 3) * 104, y = 26 + Math.floor(i / 3) * 74; g.fillStyle = '#8b9497'; g.fillRect(x, y, 94, 56); g.fillStyle = '#07090a'; g.fillRect(x + 6, y + 6, 82, 44); }
  });
}
// 2.5인치 드라이브 트레이: 타공, 손잡이, 상태등
export function driveFront(color) {
  return tex(96, 384, (g, w, h) => {
    g.fillStyle = color || '#3a4144'; g.fillRect(0, 0, w, h);
    g.fillStyle = 'rgba(255,255,255,.22)'; g.fillRect(0, 0, 5, h); g.fillStyle = 'rgba(0,0,0,.35)'; g.fillRect(w - 5, 0, 5, h);
    honeycomb(g, 14, 96, w - 28, 180, 8, color ? 'rgba(0,0,0,.42)' : '#0a0c0d');
    g.fillStyle = color ? 'rgba(255,255,255,.35)' : '#7d878a'; g.fillRect(14, 292, w - 28, 66);
    g.fillStyle = 'rgba(0,0,0,.55)'; g.fillRect(24, 302, w - 48, 14);
    g.fillStyle = '#0c0e0f'; g.fillRect(14, 18, w - 28, 62);
    dot(g, 34, 49, 11, color ? '#ffffff' : '#59e08a'); dot(g, 64, 49, 11, color ? '#3a4144' : '#4aa3e0');
  });
}
export function railTexture(units, side) {
  const u = 48;
  return tex(80, units * u, (g, w, h) => {
    g.fillStyle = '#3a4144'; g.fillRect(0, 0, w, h);
    for (let i = 0; i < units; i++) {
      const y = i * u;
      g.fillStyle = '#07090a'; for (const k of [0.17, 0.5, 0.83]) g.fillRect(side < 0 ? 52 : 14, y + u * k - 6, 13, 12);
      g.fillStyle = '#d6dcde'; g.font = '600 24px system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(units - i, side < 0 ? 25 : 54, y + u / 2);
      g.fillStyle = 'rgba(255,255,255,.18)'; g.fillRect(0, y, w, 1.5);
    }
  });
}
export function doorTexture() {
  return tex(64, 64, (g, w, h) => { g.fillStyle = 'rgba(24,28,30,1)'; g.fillRect(0, 0, w, h); g.globalCompositeOperation = 'destination-out'; for (const [x, y] of [[16, 16], [48, 48]]) dot(g, x, y, 14.5, '#000'); }, true);
}
