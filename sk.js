/*
 * Shrek Kart HD web port: page side.
 *
 *  - start screen (browsers only allow audio after a click or key press)
 *  - 25 fps game loop (one sk_frame per 40 ms, like the Android GameRenderer)
 *  - input: keyboard, mouse/touch, gamepad (see KEYS below)
 *  - audio: the game's SoundPool / MediaPlayer calls on WebAudio
 *  - saves: files the game writes are kept in IndexedDB
 */
"use strict";

const GAME_W = 854, GAME_H = 480;

/* HUD buttons in the race, in game coordinates (854x480). */
const HUD = {
  item:  { x: 675, y: 408 },   /* bottom right: use the power-up */
  slot:  { x: 768, y: 318 },   /* above it: second power-up slot */
  brake: { x: 92,  y: 410 },   /* bottom left: brake (hold) */
  pause: { x: 30,  y: 30 },
};

const ANDROID_BACK = 4, ANDROID_MENU = 82;

const SK = {
  started: false,
  mode: 0,          /* 0 menus, 1 racing, 2 race paused (from sk_mode) */
  frames: 0,
};
window.SK = SK;

/* ------------------------------------------------------------------ audio */
SK.audio = (() => {
  let ctx = null, master = null, files = [];
  const buffers = new Map();     /* index -> AudioBuffer | Promise */
  const pool = new Map();        /* "index:inst" -> { src, gain, paused, offset, start, vol, rate } */
  const big = new Map();         /* index -> { src, gain, playing, paused, offset, start, loop, vol } */
  const RATE_VOLUME = 100;       /* GLMediaPlayer.rateVolume */

  function init() {
    ctx = new (window.AudioContext || window.webkitAudioContext)();
    master = ctx.createGain();
    master.gain.value = 1;
    master.connect(ctx.destination);
    return fetch("sounds.json").then(r => r.json()).then(list => { files = list; });
  }

  function load(index) {
    if (buffers.has(index)) return Promise.resolve(buffers.get(index));   /* buffer, pending promise or null (failed) */
    const name = files[index];
    if (!name) return Promise.resolve(null);
    const p = fetch("sounds/" + name)
      .then(r => { if (!r.ok) throw new Error(r.status); return r.arrayBuffer(); })
      .then(b => new Promise((res, rej) => ctx.decodeAudioData(b, res, rej)))
      .then(buf => { buffers.set(index, buf); return buf; })
      .catch(e => { console.warn("sound " + name + ": " + e); buffers.set(index, null); return null; });
    buffers.set(index, p);
    return p;
  }
  const ready = i => { const b = buffers.get(i); return b && !(b instanceof Promise) ? b : null; };

  function startNode(buf, vol, loop, rate, offset, onended) {
    const src = ctx.createBufferSource();
    src.buffer = buf; src.loop = loop; src.playbackRate.value = rate || 1;
    const gain = ctx.createGain();
    gain.gain.value = vol;
    src.connect(gain); gain.connect(master);
    if (onended) src.onended = onended;
    src.start(0, offset % buf.duration);
    return { src, gain };
  }
  function stopNode(n) { if (n && n.src) { n.src.onended = null; try { n.src.stop(); } catch (e) {} n.src.disconnect(); n.src = null; } }

  /* SoundPool: play(..., loop = -1) in GLMediaPlayer.playSound, so effects loop until stopped. */
  function playPool(index, inst, vol) {
    const key = index + ":" + inst;
    stopNode(pool.get(key));
    const v = vol / RATE_VOLUME * 0.95;
    const entry = { src: null, gain: null, vol: v, rate: 1, paused: false, offset: 0, start: 0 };
    pool.set(key, entry);
    const go = buf => {
      if (!buf || pool.get(key) !== entry || entry.paused) return;
      Object.assign(entry, startNode(buf, entry.vol, true, entry.rate, 0));
      entry.start = ctx.currentTime;
    };
    const b = ready(index);
    if (b) go(b); else load(index).then(go);
  }

  function playBig(index, loop, vol) {
    if (index === 113 || index === 115) stopAll();    /* as GLMediaPlayer.playSoundBig */
    const old = big.get(index);
    stopNode(old);
    const entry = { src: null, gain: null, vol: vol / RATE_VOLUME, loop: !!loop, playing: true, paused: false, offset: 0, start: 0 };
    big.set(index, entry);
    const go = buf => {
      if (!buf || big.get(index) !== entry || !entry.playing) return;
      Object.assign(entry, startNode(buf, entry.vol, entry.loop, 1, entry.offset, () => {
        entry.playing = false; entry.src = null;
        Module._sk_music_done(index);
      }));
      entry.start = ctx.currentTime - entry.offset;
    };
    const b = ready(index);
    if (b) go(b); else load(index).then(go);
  }

  function stopAll() {
    for (const e of pool.values()) stopNode(e);
    pool.clear();
    for (const e of big.values()) { stopNode(e); e.playing = false; }
  }

  /* operation numbers: enum in java.c */
  function call(op, index, inst, value) {
    if (!ctx) return;
    const key = index + ":" + inst;
    switch (op) {
      case 0: playPool(index, inst, value); break;
      case 1: { stopNode(pool.get(key)); pool.delete(key); break; }
      case 2: { const e = pool.get(key); if (e && e.src) { e.offset = ctx.currentTime - e.start; stopNode(e); e.paused = true; } break; }
      case 3: { const e = pool.get(key), b = ready(index); if (e && e.paused && b) { e.paused = false; Object.assign(e, startNode(b, e.vol, true, e.rate, e.offset)); e.start = ctx.currentTime - e.offset; } break; }
      case 4: { const e = pool.get(key); if (e) { e.vol = value / RATE_VOLUME * 0.95; if (e.gain) e.gain.gain.value = e.vol; } break; }
      case 5: { const e = pool.get(key); if (e) { e.rate = value; if (e.src) e.src.playbackRate.value = value; } break; }
      case 6: load(index); break;
      case 7: break;
      case 8: playBig(index, inst, value); break;
      case 9: { const e = big.get(index); if (e) { stopNode(e); e.playing = false; } break; }
      case 10: { const e = big.get(index); if (e && e.src) { e.offset = ctx.currentTime - e.start; stopNode(e); e.paused = true; e.playing = false; } break; }
      case 11: { const e = big.get(index); if (e && e.paused) { e.paused = false; const off = e.offset; playBig(index, e.loop, e.vol * RATE_VOLUME); big.get(index).offset = off; } else playBig(index, 0, 100); break; }
      case 12: { const e = big.get(index); if (e) { e.vol = value / RATE_VOLUME; if (e.gain) e.gain.gain.value = e.vol; } break; }
      case 13: { const e = big.get(index); if (e) { e.offset = 0; if (e.playing) playBig(index, e.loop, e.vol * RATE_VOLUME); } break; }
      case 14: load(index); break;
      case 15: stopAll(); break;
    }
  }

  function query(op, index) {
    switch (op) {
      case 0: { const e = big.get(index); return e && e.playing ? 1 : 0; }   /* isMediaPlaying */
      case 1: case 2: return 0;                                            /* "loaded": playback starts once decoded */
    }
    return 0;
  }

  function setMuted(m) { if (master) master.gain.value = m ? 0 : 1; }
  function suspend(s) { if (ctx) (s ? ctx.suspend() : ctx.resume()); }
  return { init, call, query, setMuted, suspend, get ctx() { return ctx; } };
})();

/* ------------------------------------------------------------------ saves */
SK.saves = (() => {
  const DB = "shrekkart-web", STORE = "files";
  let db = null;
  const norm = p => p.replace(/\/+/g, "/").replace(/^\.\//, "");
  function open() {
    return new Promise(res => {
      try {
        const rq = indexedDB.open(DB, 1);
        rq.onupgradeneeded = () => rq.result.createObjectStore(STORE);
        rq.onsuccess = () => { db = rq.result; res(); };
        rq.onerror = () => res();
      } catch (e) { res(); }
    });
  }
  /* Copy saved files over the packaged defaults (before the game starts). */
  async function restore() {
    await open();
    if (!db) return;
    await new Promise(res => {
      const tx = db.transaction(STORE, "readonly"), st = tx.objectStore(STORE);
      const rq = st.openCursor();
      rq.onsuccess = () => {
        const c = rq.result;
        if (!c) return res();
        try { Module.FS.writeFile("/data/" + c.key, new Uint8Array(c.value)); console.log("restored save " + c.key); } catch (e) { console.warn(e); }
        c.continue();
      };
      rq.onerror = () => res();
    });
  }
  function changed(path, deleted) {
    if (!db) return;
    const key = norm(path);
    const tx = db.transaction(STORE, "readwrite"), st = tx.objectStore(STORE);
    if (deleted) st.delete(key);
    else { try { st.put(Module.FS.readFile("/data/" + key).buffer, key); } catch (e) { console.warn("save " + key + ": " + e); } }
  }
  function clear() { if (db) db.transaction(STORE, "readwrite").objectStore(STORE).clear(); }
  return { restore, changed, clear };
})();

/* ------------------------------------------------------------------ input */
const canvas = document.getElementById("canvas");
const cursorEl = document.getElementById("cursor");

function toGame(clientX, clientY) {
  const r = canvas.getBoundingClientRect();
  const x = Math.round((clientX - r.left) * GAME_W / r.width);
  const y = Math.round((clientY - r.top) * GAME_H / r.height);
  return [Math.max(0, Math.min(GAME_W - 1, x)), Math.max(0, Math.min(GAME_H - 1, y))];
}
const touch = (type, x, y, id) => { if (SK.started) Module._sk_touch(type, x | 0, y | 0, id); };

/* Mouse and touchscreen act as the phone's touchscreen. */
let mouseDown = false;
canvas.addEventListener("mousedown", e => { if (e.button !== 0) return; mouseDown = true; hideCursor(); touch(1, ...toGame(e.clientX, e.clientY), 0); e.preventDefault(); });
window.addEventListener("mousemove", e => { if (mouseDown) touch(2, ...toGame(e.clientX, e.clientY), 0); });
window.addEventListener("mouseup", e => { if (mouseDown && e.button === 0) { mouseDown = false; touch(0, ...toGame(e.clientX, e.clientY), 0); } });
for (const [ev, type] of [["touchstart", 1], ["touchmove", 2], ["touchend", 0], ["touchcancel", 0]]) {
  canvas.addEventListener(ev, e => {
    for (const t of e.changedTouches) touch(type, ...toGame(t.clientX, t.clientY), 10 + (t.identifier % 20));
    e.preventDefault();
  }, { passive: false });
}

/*
 * Keyboard.
 *  Racing:  Left/Right or A/D steer, Up/W/Space use power-up, Down/S/Shift brake,
 *           E/Q second power-up slot, Esc/P pause.
 *  Menus:   arrows/WASD move the cursor, Enter/Space tap, Esc/Backspace back.
 */
const KEYS = {
  steerLeft: ["ArrowLeft", "KeyA"], steerRight: ["ArrowRight", "KeyD"],
  item: ["ArrowUp", "KeyW", "Space"], brake: ["ArrowDown", "KeyS", "ShiftLeft", "ShiftRight"], slot: ["KeyE", "KeyQ"],
  pause: ["Escape", "KeyP"],
  up: ["ArrowUp", "KeyW"], down: ["ArrowDown", "KeyS"], left: ["ArrowLeft", "KeyA"], right: ["ArrowRight", "KeyD"],
  tap: ["Enter", "NumpadEnter", "Space"], back: ["Escape", "Backspace"],
  mute: ["KeyM"], fullscreen: ["KeyF"], help: ["KeyH", "F1"],
};
const held = new Set();
const is = (code, act) => KEYS[act].includes(code);

/* Touch ids per held race button, so several can be held with steering. */
const hudHeld = new Map();   /* action -> code holding it */
function hudPress(action, code) {
  if (hudHeld.has(action)) return;
  hudHeld.set(action, code);
  const b = HUD[action];
  touch(1, b.x, b.y, 30 + Object.keys(HUD).indexOf(action));
}
function hudRelease(action) {
  if (!hudHeld.has(action)) return;
  hudHeld.delete(action);
  const b = HUD[action];
  touch(0, b.x, b.y, 30 + Object.keys(HUD).indexOf(action));
}

/* Keyboard cursor for the touch menus. */
const cursor = { x: GAME_W / 2, y: GAME_H / 2, visible: false, vx: 0, vy: 0, tapping: false };
function showCursor() { cursor.visible = true; cursorEl.style.display = "block"; placeCursor(); }
function hideCursor() { cursor.visible = false; cursorEl.style.display = "none"; }
function placeCursor() {
  const r = canvas.getBoundingClientRect();
  cursorEl.style.left = (r.left + window.scrollX + cursor.x * r.width / GAME_W) + "px";
  cursorEl.style.top = (r.top + window.scrollY + cursor.y * r.height / GAME_H) + "px";
}
function backKey() { Module._sk_key(1, ANDROID_BACK); setTimeout(() => Module._sk_key(0, ANDROID_BACK), 60); }

window.addEventListener("keydown", e => {
  if (!SK.started) return;
  const code = e.code;
  if (["Space", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Backspace", "Tab"].includes(code)) e.preventDefault();
  if (e.repeat) return;
  held.add(code);
  if (is(code, "mute")) { SK.muted = !SK.muted; SK.audio.setMuted(SK.muted); toast(SK.muted ? "Sound off" : "Sound on"); return; }
  if (is(code, "fullscreen")) { toggleFullscreen(); return; }
  if (is(code, "help")) { toggleHelp(); return; }
  if (SK.mode === 1) {
    if (is(code, "item")) hudPress("item", code);
    else if (is(code, "brake")) hudPress("brake", code);
    else if (is(code, "slot")) hudPress("slot", code);
    else if (is(code, "pause")) backKey();
  } else {
    if (is(code, "tap")) {
      if (!cursor.visible) { showCursor(); return; }
      cursor.tapping = true; touch(1, cursor.x, cursor.y, 50); cursorEl.classList.add("down");
    } else if (is(code, "back")) backKey();
    else if (is(code, "up") || is(code, "down") || is(code, "left") || is(code, "right")) showCursor();
  }
});
window.addEventListener("keyup", e => {
  const code = e.code;
  held.delete(code);
  for (const [action, c] of hudHeld) if (c === code) hudRelease(action);
  if (is(code, "tap") && cursor.tapping) { cursor.tapping = false; touch(0, cursor.x, cursor.y, 50); cursorEl.classList.remove("down"); }
});
window.addEventListener("blur", () => { held.clear(); for (const a of [...hudHeld.keys()]) hudRelease(a); });

const anyHeld = act => KEYS[act].some(k => held.has(k));

/* Gamepad: left stick / d-pad steer and move the cursor; A = tap / power-up,
 * X = brake, Y = second slot, B = back, Start = pause. */
const pad = { prev: [] };
function readPad() {
  const pads = navigator.getGamepads ? navigator.getGamepads() : [];
  const gp = [...pads].find(p => p && p.connected);
  if (!gp) return null;
  const b = i => !!(gp.buttons[i] && gp.buttons[i].pressed);
  const now = { a: b(0), b: b(1), x: b(2), y: b(3), start: b(9), up: b(12), down: b(13), left: b(14), right: b(15) };
  const edge = k => now[k] && !pad.prev[k];
  const rel = k => !now[k] && pad.prev[k];
  pad.prev = now;
  let sx = Math.abs(gp.axes[0] || 0) > 0.15 ? gp.axes[0] : 0, sy = Math.abs(gp.axes[1] || 0) > 0.15 ? gp.axes[1] : 0;
  if (now.left) sx = -1; if (now.right) sx = 1; if (now.up) sy = -1; if (now.down) sy = 1;
  return { now, edge, rel, sx, sy };
}

/* Per-frame input: steering ramp, cursor motion, gamepad. */
let steer = 0;
function pollInput(dt) {
  const gp = readPad();
  let target = 0;
  if (anyHeld("steerLeft")) target -= 1;
  if (anyHeld("steerRight")) target += 1;
  if (gp && SK.mode === 1 && gp.sx) target = gp.sx;
  /* keys ramp in over ~150 ms and recentre faster, like easing a phone back level */
  const rate = (target === 0 ? 10 : 6.5) * dt;
  steer += Math.max(-rate, Math.min(rate, target - steer));
  if (Math.abs(steer) < 0.01 && target === 0) steer = 0;
  Module._sk_steer(SK.mode === 1 ? steer : 0);

  if (SK.mode === 1) {
    if (gp) {
      for (const [btn, act] of [["a", "item"], ["x", "brake"], ["y", "slot"]]) {
        if (gp.edge(btn)) hudPress(act, "pad-" + btn);
        if (gp.rel(btn)) hudRelease(act);
      }
      if (gp.edge("start") || gp.edge("b")) backKey();
    }
    if (cursor.visible) hideCursor();
    return;
  }
  /* menus: move the cursor */
  let mx = 0, my = 0;
  if (anyHeld("left")) mx -= 1; if (anyHeld("right")) mx += 1;
  if (anyHeld("up")) my -= 1; if (anyHeld("down")) my += 1;
  if (gp) { if (gp.sx || gp.sy) { mx = gp.sx; my = gp.sy; } }
  if (mx || my) {
    if (!cursor.visible) showCursor();
    cursor.speed = Math.min(900, (cursor.speed || 250) + 1200 * dt);
    cursor.x = Math.max(0, Math.min(GAME_W - 1, cursor.x + mx * cursor.speed * dt));
    cursor.y = Math.max(0, Math.min(GAME_H - 1, cursor.y + my * cursor.speed * dt));
    placeCursor();
    if (cursor.tapping) touch(2, cursor.x, cursor.y, 50);
  } else cursor.speed = 0;
  if (gp) {
    if (gp.edge("a")) { if (!cursor.visible) showCursor(); cursor.tapping = true; touch(1, cursor.x, cursor.y, 50); cursorEl.classList.add("down"); }
    if (gp.rel("a") && cursor.tapping) { cursor.tapping = false; touch(0, cursor.x, cursor.y, 50); cursorEl.classList.remove("down"); }
    if (gp.edge("b")) backKey();
  }
}

/* ------------------------------------------------------------------ UI */
const statusEl = document.getElementById("status");
const startEl = document.getElementById("start");
const helpEl = document.getElementById("help");
const statsEl = document.getElementById("stats");
function toast(msg) { const t = document.getElementById("toast"); t.textContent = msg; t.classList.add("on"); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove("on"), 1200); }
function toggleHelp(force) { helpEl.classList.toggle("on", force === undefined ? !helpEl.classList.contains("on") : force); }
function toggleFullscreen() {
  const el = document.getElementById("stage");
  if (document.fullscreenElement) document.exitFullscreen(); else if (el.requestFullscreen) el.requestFullscreen({ navigationUI: "hide" }).catch(() => {});
}
document.getElementById("btn-help").onclick = () => toggleHelp();
document.getElementById("btn-full").onclick = toggleFullscreen;
document.getElementById("btn-mute").onclick = () => { SK.muted = !SK.muted; SK.audio.setMuted(SK.muted); toast(SK.muted ? "Sound off" : "Sound on"); };
helpEl.onclick = () => toggleHelp(false);
window.addEventListener("resize", () => { if (cursor.visible) placeCursor(); });

function language() {
  const l = (navigator.language || "en").slice(0, 2).toLowerCase();
  return { en: 0, fr: 1, de: 2, es: 3, it: 4, ja: 5, ko: 6 }[l] || 0;
}

/* ------------------------------------------------------------------ main loop */
const FRAME_MS = 40;
let last = 0, nextAt = 0, statT = 0, statFrames = 0, statIns = 0, statBusy = 0;

function loop(now) {
  requestAnimationFrame(loop);
  if (!SK.started || document.hidden) return;
  const dt = last ? Math.min(0.1, (now - last) / 1000) : 0;
  last = now;
  if (now < nextAt - 2) { pollInput(dt); return; }
  nextAt = Math.max(nextAt + FRAME_MS, now - FRAME_MS);   /* catch up at most one frame */
  pollInput(dt);
  const t0 = performance.now();
  Module._sk_frame();
  SK.mode = Module._sk_mode();
  const t1 = performance.now();
  statBusy += t1 - t0; statFrames++; SK.frames++;
  if (now - statT > 1000) {
    const ins = Module._sk_icount();
    if (statT) statsEl.textContent = `${(statFrames * 1000 / (now - statT)).toFixed(0)} fps · ${(statBusy / statFrames).toFixed(1)} ms/frame · ${((ins - statIns) / (now - statT) / 1000).toFixed(0)} M ARM insns/s`;
    statT = now; statFrames = 0; statBusy = 0; statIns = ins;
  }
}

document.addEventListener("visibilitychange", () => {
  if (!SK.started) return;
  SK.audio.suspend(document.hidden);
  Module._sk_focus(document.hidden ? 0 : 1);
});

async function start() {
  if (SK.starting) return;
  SK.starting = true;
  startEl.classList.add("busy");
  startEl.querySelector(".msg").textContent = "Starting…";
  await SK.audio.init().catch(e => console.warn("audio: " + e));
  await SK.saves.restore();
  /* let the message paint before the first (long) frames */
  await new Promise(r => setTimeout(r, 30));
  const rc = Module._sk_start(language());
  if (rc !== 0) {
    startEl.querySelector(".msg").textContent = rc === -1 ? "This browser does not support WebGL 2." : "Could not start the game (error " + rc + "). See the console.";
    return;
  }
  SK.started = true;
  startEl.style.display = "none";
  canvas.focus();
  requestAnimationFrame(loop);
}

/* Emscripten module */
var Module = window.Module = {
  canvas,
  print: t => console.log(t),
  printErr: t => console.warn(t),
  setStatus: t => {
    if (!t) return;
    const m = t.match(/\((\d+(\.\d+)?)\/(\d+)\)/);
    statusEl.textContent = m ? `Loading game data… ${Math.round(100 * m[1] / m[3])}%` : t;
  },
  onRuntimeInitialized: () => {
    statusEl.textContent = "";
    startEl.classList.add("ready");
    startEl.querySelector(".msg").textContent = "Click or press any key to start";
    const go = e => { if (e && e.type === "keydown" && ["F5", "F12"].includes(e.key)) return; window.removeEventListener("keydown", go); startEl.removeEventListener("click", go); start(); };
    window.addEventListener("keydown", go);
    startEl.addEventListener("click", go);
  },
};
