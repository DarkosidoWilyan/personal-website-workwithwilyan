"use strict";

/*
 * script.js — turns the page into a little desktop OS.
 * Without JS every window is stacked and every link is a plain #anchor.
 *
 *  - Window manager: open / focus / minimize / close / drag ([data-win]).
 *  - Taskbar: one button per open window, Start menu, clock.
 *  - The URL follows the focused window: works have their own page
 *    (/work/<slug>), other windows a hash on the home page (/#about).
 *    Old #work-<id> links still open the right window.
 *  - A work page only contains its own work; the windows it lacks are loaded
 *    from the home page when first opened.
 *  - Keyboard: Esc closes the top window, number keys open a work,
 *    A / C / W open About / Contact / My Works, arrows move between folders.
 *  - Loading window once per browser session (skipped for reduced motion).
 *  - Copy button on mailto: contacts.
 */

const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
const compact = window.matchMedia("(max-width: 719px)");

const OS = document.getElementById("os");
const SCREEN = document.getElementById("screen");
const TASKS = document.getElementById("tasks");
const START = document.getElementById("start");
const START_MENU = document.getElementById("start-menu");
const WINS = Array.from(document.querySelectorAll("[data-win]"));
const FOLDERS = Array.from(document.querySelectorAll("#menu-works .folder"));
const BOOT_KEY = "wilyan-desktop-booted";
const INTRO_PLAYER = document.getElementById("intro-player");
const INTRO_VIDEO = document.getElementById("intro-video");
const INTRO_CLOSE = document.getElementById("intro-close");
const CURSE = document.getElementById("curse");
const CURSE_BECOME = document.getElementById("curse-become");
const CURSE_SKIP = document.getElementById("curse-skip");
const CURSE_BOUNCES = 27;

const GAP = 16;
let zTop = 10;
let cascade = 0;
const opened = []; // open windows, in the order they were opened (taskbar order)
const stack = []; // open windows, bottom → top

const isOpen = (w) => opened.includes(w);
const isMin = (w) => w.classList.contains("is-min");
const topWin = () => [...stack].reverse().find((w) => !isMin(w)) || null;
const winFor = (id) => {
  const el = id ? document.getElementById(id) : null;
  return el ? el.closest("[data-win]") : null;
};

/* ---------------------------------------------------------------- placement */

function place(win) {
  if (win.dataset.placed) return;
  win.dataset.placed = "1";
  const sw = SCREEN.clientWidth;
  const sh = SCREEN.clientHeight;
  const w = win.offsetWidth;
  const iconsRight = (document.querySelector(".icons")?.getBoundingClientRect().right || 0) + GAP;
  let left;
  let top;

  if (win.id === "hello") {
    left = iconsRight;
    top = GAP + 8;
  } else if (win.id === "works") {
    const right = iconsRight + Math.min(440, sw - GAP * 2) + GAP * 2;
    left = right + w <= sw - GAP ? right : Math.max(iconsRight, sw - w - GAP);
    top = right + w <= sw - GAP ? GAP * 5 : GAP * 9;
  } else {
    left = Math.round((sw - w) / 2) + cascade * 28;
    top = GAP + 12 + cascade * 28;
    cascade = (cascade + 1) % 6;
  }
  move(win, left, Math.min(top, Math.max(GAP, sh - win.offsetHeight - GAP)));
}

function move(win, left, top) {
  const sw = SCREEN.clientWidth;
  const sh = SCREEN.clientHeight;
  const w = win.offsetWidth;
  const x = Math.min(Math.max(left, 80 - w), sw - w);
  const y = Math.min(Math.max(top, 0), sh - 40);
  win.style.left = `${Math.round(x)}px`;
  win.style.top = `${Math.round(y)}px`;
}

/* ----------------------------------------------------------- window manager */

function syncUrl() {
  const top = topWin();
  const path = top?.dataset.url || "/";
  const hash = top && !top.dataset.url ? `#${top.id}` : "";
  document.title = top?.dataset.pageTitle || document.body.dataset.homeTitle;
  if (path !== location.pathname || hash !== location.hash) {
    history.replaceState(null, "", path + location.search + hash);
  }
}

function focusInside(win) {
  const el =
    win.querySelector("[data-autofocus]") ||
    win.querySelector(".doc__title") ||
    win.querySelector(".folder") ||
    win;
  el.focus({ preventScroll: true });
}

function raise(win, { focus = false } = {}) {
  const i = stack.indexOf(win);
  if (i !== -1) stack.splice(i, 1);
  stack.push(win);
  win.style.zIndex = String(++zTop);
  WINS.forEach((w) => w.classList.toggle("is-top", w === win));
  if (focus) focusInside(win);
  renderTasks();
  syncUrl();
}

function openWin(win, { focus = true, target = null } = {}) {
  if (!win) return;
  const fresh = !isOpen(win);
  if (fresh) {
    buddyReact(win);
    opened.push(win);
    win.classList.add("is-open");
    const body = win.querySelector(".win__body");
    if (body) body.scrollTop = 0;
    place(win);
  }
  if (win.id === "catcam") startCatcam(win);
  win.classList.remove("is-min");
  raise(win, { focus });
  if (target && target !== win) {
    target.scrollIntoView({ block: "nearest" });
    target.focus?.({ preventScroll: true });
  }
}

function afterHide(win) {
  win.classList.remove("is-top");
  const next = topWin();
  if (next) raise(next, { focus: true });
  else {
    renderTasks();
    syncUrl();
    START.focus({ preventScroll: true });
  }
}

function closeWin(win) {
  if (!isOpen(win)) return;
  opened.splice(opened.indexOf(win), 1);
  stack.splice(stack.indexOf(win), 1);
  win.classList.remove("is-open", "is-min");
  if (win.id === "catcam") stopCatcam(win);
  afterHide(win);
}

function startCatcam(win) {
  const frame = win.querySelector(".catcam__frame");
  if (frame && frame.dataset.active !== "1") {
    frame.src = frame.dataset.src;
    frame.dataset.active = "1";
  }
}

function stopCatcam(win) {
  const frame = win.querySelector(".catcam__frame");
  if (frame?.src) {
    frame.src = "about:blank";
    delete frame.dataset.active;
  }
}

function minimizeWin(win) {
  if (!isOpen(win) || isMin(win)) return;
  win.classList.add("is-min");
  afterHide(win);
}

/* ------------------------------------------------------------------ chrome */

function addMinimize(win) {
  const bar = win.querySelector(".win__bar");
  const close = bar?.querySelector(".win__x");
  if (!bar || !close) return;
  const min = document.createElement("button");
  min.type = "button";
  min.className = "win__min";
  min.setAttribute("aria-label", "Minimize");
  min.textContent = "_";
  bar.insertBefore(min, close);
}

function renderTasks() {
  const top = topWin();
  TASKS.replaceChildren(
    ...opened.map((win) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "task";
      b.textContent = win.dataset.title || win.id;
      b.setAttribute("aria-pressed", String(win === top));
      b.addEventListener("click", () => {
        if (win === top) minimizeWin(win);
        else openWin(win);
      });
      return b;
    })
  );
}

function addDrag(win) {
  const bar = win.querySelector(".win__bar");
  if (!bar) return;
  bar.addEventListener("pointerdown", (e) => {
    if (compact.matches || e.button !== 0 || e.target.closest("a, button")) return;
    e.preventDefault();
    raise(win);
    const dx = e.clientX - win.offsetLeft;
    const dy = e.clientY - win.offsetTop;
    bar.setPointerCapture(e.pointerId);
    win.classList.add("is-dragging");
    const onMove = (ev) => move(win, ev.clientX - dx, ev.clientY - dy);
    const onUp = () => {
      win.classList.remove("is-dragging");
      bar.removeEventListener("pointermove", onMove);
      bar.removeEventListener("pointerup", onUp);
      bar.removeEventListener("pointercancel", onUp);
    };
    bar.addEventListener("pointermove", onMove);
    bar.addEventListener("pointerup", onUp);
    bar.addEventListener("pointercancel", onUp);
  });
}

/* -------------------------------------------------------------- start menu */

function toggleStart(open = START_MENU.hidden) {
  START_MENU.hidden = !open;
  START.setAttribute("aria-expanded", String(open));
  if (open) START_MENU.querySelector(".start-menu__item")?.focus();
}

function initStart() {
  START.addEventListener("click", () => toggleStart());
  document.addEventListener("pointerdown", (e) => {
    if (!START_MENU.hidden && !e.target.closest("#start-menu, #start")) toggleStart(false);
  });
  START_MENU.querySelector("[data-restart]")?.addEventListener("click", () => {
    try {
      sessionStorage.removeItem(BOOT_KEY);
    } catch {}
    location.href = "/" + location.search;
  });
}

function initClock() {
  const clock = document.getElementById("clock");
  if (!clock) return;
  const fmt = new Intl.DateTimeFormat([], { hour: "2-digit", minute: "2-digit" });
  const tick = () => {
    const now = new Date();
    clock.textContent = fmt.format(now);
    clock.dateTime = now.toISOString();
  };
  tick();
  setInterval(tick, 15000);
}

/* ------------------------------------------------------------------ router */

function hashId(hash) {
  try {
    return decodeURIComponent(hash.slice(1));
  } catch {
    return "";
  }
}

/** Window (or element) id an in-page link points at, "" for any other link. */
function linkId(link) {
  const href = link.getAttribute("href");
  return link.dataset.view || (href.startsWith("#") ? hashId(href) : "");
}

let homeWindows = null;

/** The home page's windows by id, fetched once. */
function loadHomeWindows() {
  homeWindows ??= fetch("/")
    .then((res) => {
      if (!res.ok) throw new Error(`home page: ${res.status}`);
      return res.text();
    })
    .then((html) => {
      const doc = new DOMParser().parseFromString(html, "text/html");
      return new Map(Array.from(doc.querySelectorAll("[data-win]"), (win) => [win.id, win]));
    })
    .catch((error) => {
      homeWindows = null;
      throw error;
    });
  return homeWindows;
}

/** Opens a window by id, loading it first when this page does not have it. */
async function openById(id, href = `/#${id}`) {
  if (!winFor(id)) {
    try {
      const win = (await loadHomeWindows()).get(id);
      if (!win) throw new Error(`no window "${id}"`);
      if (!winFor(id)) {
        document.getElementById("windows").append(win);
        WINS.push(win);
        setupWin(win);
      }
    } catch {
      location.href = href;
      return;
    }
  }
  openWin(winFor(id), { target: document.getElementById(id) });
}

function openFromHash() {
  const id = hashId(location.hash);
  if (winFor(id)) openById(id);
}

function initLinks() {
  document.addEventListener("click", (e) => {
    if (e.defaultPrevented || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    if (e.target.closest("[data-intro-open]")) {
      e.preventDefault();
      if (!START_MENU.hidden) toggleStart(false);
      openIntro();
      return;
    }
    const link = e.target.closest('a[href^="#"], a[data-view]');
    if (!link) return;
    const ownWin = link.closest("[data-win]");

    if (ownWin && link.classList.contains("win__x")) {
      e.preventDefault();
      closeWin(ownWin);
      return;
    }

    const id = linkId(link);
    const win = winFor(id);
    if (!win && !link.dataset.view) return;
    e.preventDefault();
    if (!START_MENU.hidden) toggleStart(false);
    if (ownWin && link.classList.contains("btn--back") && ownWin !== win) closeWin(ownWin);
    openById(id, link.href);
  });

  document.addEventListener("click", (e) => {
    const min = e.target.closest(".win__min");
    if (min) minimizeWin(min.closest("[data-win]"));
  });

  // Fetch missing windows as soon as a link to one is hovered or focused.
  const warmUp = (e) => {
    const link = e.target.closest?.("a[data-view]");
    if (link && !winFor(link.dataset.view)) loadHomeWindows().catch(() => {});
  };
  document.addEventListener("pointerover", warmUp);
  document.addEventListener("focusin", warmUp);

  window.addEventListener("hashchange", openFromHash);
  window.addEventListener("resize", () => {
    opened.forEach((w) => move(w, w.offsetLeft, w.offsetTop));
  });
}

/** One-time wiring for a window, whether in the page or loaded later. */
function setupWin(win) {
  win.tabIndex = -1;
  addMinimize(win);
  addDrag(win);
  win.addEventListener("pointerdown", () => {
    if (stack[stack.length - 1] !== win) raise(win);
  });
  win.addEventListener("focusin", () => {
    if (isOpen(win) && !isMin(win) && stack[stack.length - 1] !== win) raise(win);
  });
}

/* --------------------------------------------------------------- keyboard */

const NEXT = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 };
const SHORTCUTS = { a: "about", c: "contact", w: "works", h: "hello" };

function initKeyboard() {
  document.addEventListener("keydown", (e) => {
    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.target.closest?.("input, textarea, select")) return;

    if (e.key === "Escape") {
      e.preventDefault();
      if (INTRO_PLAYER && !INTRO_PLAYER.hidden) {
        closeIntro();
      } else if (CURSE && !CURSE.hidden) {
        closeCurse();
      } else if (!START_MENU.hidden) {
        toggleStart(false);
        START.focus();
      } else {
        const top = topWin();
        if (top) closeWin(top);
      }
      return;
    }

    if (INTRO_PLAYER && !INTRO_PLAYER.hidden) {
      if (/^[1-9]$/.test(e.key) || SHORTCUTS[e.key.toLowerCase()]) {
        e.preventDefault();
        return;
      }
    }

    if (e.key in NEXT && FOLDERS.includes(document.activeElement)) {
      e.preventDefault();
      const i = FOLDERS.indexOf(document.activeElement);
      FOLDERS[(i + NEXT[e.key] + FOLDERS.length) % FOLDERS.length].focus();
      return;
    }

    if (e.key in NEXT && !START_MENU.hidden) {
      const items = Array.from(START_MENU.querySelectorAll(".start-menu__item"));
      const i = items.indexOf(document.activeElement);
      if (i === -1) return;
      e.preventDefault();
      items[(i + NEXT[e.key] + items.length) % items.length].focus();
      return;
    }

    const n = Number.parseInt(e.key, 10);
    if (n >= 1 && n <= FOLDERS.length) {
      e.preventDefault();
      openById(FOLDERS[n - 1].dataset.view, FOLDERS[n - 1].href);
      return;
    }

    const id = SHORTCUTS[e.key.toLowerCase()];
    if (id && (winFor(id) || document.querySelector(`a[data-view="${id}"]`))) {
      e.preventDefault();
      openById(id);
    }
  });
}

/* ------------------------------------------------------------------- boot */

function initBoot() {
  const boot = document.getElementById("boot");
  let booted = false;
  try {
    booted = sessionStorage.getItem(BOOT_KEY) === "1";
  } catch {}
  if (!boot || booted || reducedMotion.matches || location.hash !== "" || document.body.dataset.pageWindow) return;

  const html = document.documentElement;
  html.classList.add("is-booting");
  const duration = Number.parseFloat(getComputedStyle(html).getPropertyValue("--dur-boot")) || 1400;

  let timer = null;
  function finish() {
    if (!html.classList.contains("is-booting")) return;
    clearTimeout(timer);
    html.classList.remove("is-booting");
    document.removeEventListener("keydown", finish, true);
    boot.removeEventListener("click", finish);
    try {
      sessionStorage.setItem(BOOT_KEY, "1");
    } catch {}
  }

  timer = setTimeout(finish, duration + 350);
  document.addEventListener("keydown", finish, true);
  boot.addEventListener("click", finish);
}

/* ------------------------------------------------------------------ buddy */

const SAY = document.getElementById("buddy-say");
const BEAR = document.getElementById("buddy-bear");
const TIPS = [
  "Hi! I'm Wilyan's space bear.",
  "Tip: drag a window by its title bar.",
  "Tip: press 1–5 to open a work.",
  "Tip: the Start menu has everything.",
  "Tip: Esc closes the top window.",
];
const WIN_LINES = {
  works: "Pick a folder, any folder.",
  about: "That's Wilyan in a nutshell.",
  contact: "Say hi, don't be shy!",
};
let buddyReady = false;
let sayTimer = null;
let tip = 0;
let beingThrown = false;
let bounceCount = 0;
let curseTriggered = false;
let curseTimers = [];

function say(text, ms = 5000) {
  if (!SAY) return;
  SAY.hidden = true;
  SAY.textContent = text;
  void SAY.offsetWidth;
  SAY.hidden = false;
  clearTimeout(sayTimer);
  sayTimer = setTimeout(() => {
    SAY.hidden = true;
  }, ms);
}

function buddyReact(win) {
  if (!buddyReady) return;
  if (WIN_LINES[win.id]) say(WIN_LINES[win.id]);
  else if (win.classList.contains("doc")) say("Good read. Esc closes it.");
}

function greeting() {
  const h = new Date().getHours();
  const part = h < 11 ? "pagi" : h < 15 ? "siang" : h < 18 ? "sore" : "malam";
  return `Selamat ${part}! Welcome to Wilyan's desktop.`;
}

function isLocalPreview() {
  return ["localhost", "127.0.0.1"].includes(location.hostname) || location.hostname.endsWith("preview.devinapps.com");
}

function registerBounce() {
  bounceCount += 1;
  BEAR.classList.remove("is-boing");
  void BEAR.offsetWidth;
  BEAR.classList.add("is-boing");
  if (bounceCount === CURSE_BOUNCES) triggerCurse();
}

function initDrift() {
  const buddy = document.getElementById("buddy");
  let x = 0;
  let y = 0;
  let timer = null;
  let frame = 0;
  let lastBoing = 0;
  let touchingWall = false;

  const bounds = () => {
    const area = buddy.offsetParent;
    return area
      ? { w: area.clientWidth, h: area.clientHeight, maxX: Math.max(0, area.clientWidth - buddy.offsetWidth), maxY: Math.max(0, area.clientHeight - buddy.offsetHeight) }
      : null;
  };

  const put = (nx, ny, secs = 0) => {
    const b = bounds();
    if (!b) return;
    const hitWall = nx < 0 || nx > b.maxX || ny < 0 || ny > b.maxY;
    if (hitWall && !touchingWall) registerBounce();
    touchingWall = hitWall;
    x = Math.min(Math.max(nx, 0), b.maxX);
    y = Math.min(Math.max(ny, 0), b.maxY);
    buddy.style.setProperty("--drift", `${secs}s`);
    buddy.style.setProperty("--bx", `${x}px`);
    buddy.style.setProperty("--by", `${y}px`);
    buddy.classList.toggle("is-east", x > b.w / 2);
    buddy.classList.toggle("is-high", y < 120);
  };

  const stop = () => {
    clearTimeout(timer);
    cancelAnimationFrame(frame);
    const m = new DOMMatrixReadOnly(getComputedStyle(buddy).transform);
    put(m.m41, m.m42);
  };

  const schedule = (ms) => {
    clearTimeout(timer);
    if (!reducedMotion.matches) timer = setTimeout(drift, ms + 1000 + Math.random() * 3000);
  };

  function drift() {
    const b = bounds();
    if (!b) return;
    const nx = Math.round(Math.random() * b.maxX);
    const ny = Math.round(Math.random() * b.maxY);
    const secs = Math.max(6, Math.hypot(nx - x, ny - y) / 50);
    put(nx, ny, secs);
    schedule(secs * 1000);
  }

  function fling(vx, vy) {
    let last = performance.now();
    const step = (now) => {
      const dt = Math.min(now - last, 40);
      last = now;
      const b = bounds();
      if (!b) return;
      let nx = x + vx * dt;
      let ny = y + vy * dt;
      let hit = false;
      if (nx < 0 || nx > b.maxX) {
        nx = nx < 0 ? 0 : b.maxX;
        vx = -vx * 0.86;
        hit = true;
      }
      if (ny < 0 || ny > b.maxY) {
        ny = ny < 0 ? 0 : b.maxY;
        vy = -vy * 0.86;
        hit = true;
      }
      if (hit) {
        registerBounce();
        if (now - lastBoing > 2500) {
          say("Boing!", 1500);
          lastBoing = now;
        }
      }
      const drag = Math.pow(0.9992, dt);
      vx *= drag;
      vy *= drag;
      put(nx, ny);
      if (Math.hypot(vx, vy) > 0.03) frame = requestAnimationFrame(step);
      else schedule(1500);
    };
    frame = requestAnimationFrame(step);
  }

  let grab = null;
  BEAR.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    stop();
    grab = { id: e.pointerId, dx: e.clientX - x, dy: e.clientY - y, sx: e.clientX, sy: e.clientY, moved: false, trail: [] };
    BEAR.setPointerCapture(e.pointerId);
  });
  BEAR.addEventListener("pointermove", (e) => {
    if (!grab || e.pointerId !== grab.id) return;
    if (!grab.moved && Math.hypot(e.clientX - grab.sx, e.clientY - grab.sy) < 5) return;
    if (!grab.moved) {
      grab.moved = true;
      buddy.classList.add("is-held");
    }
    put(e.clientX - grab.dx, e.clientY - grab.dy);
    grab.trail.push({ x, y, t: e.timeStamp });
    if (grab.trail.length > 5) grab.trail.shift();
  });
  const release = (e) => {
    if (!grab || e.pointerId !== grab.id) return;
    const { moved, trail } = grab;
    grab = null;
    buddy.classList.remove("is-held");
    if (!moved) {
      schedule(2500);
      return;
    }
    beingThrown = true;
    setTimeout(() => {
      beingThrown = false;
    }, 0);
    const first = trail[0];
    const span = first ? e.timeStamp - first.t : 0;
    const vx = span > 0 ? (x - first.x) / span : 0;
    const vy = span > 0 ? (y - first.y) / span : 0;
    const speed = Math.hypot(vx, vy);
    const cap = speed > 3 ? 3 / speed : 1;
    if (reducedMotion.matches || speed < 0.05) schedule(2500);
    else {
      if (speed > 0.6) say("Wheee!", 1500);
      fling(vx * cap, vy * cap);
    }
  };
  BEAR.addEventListener("pointerup", release);
  BEAR.addEventListener("pointercancel", release);
  BEAR.addEventListener("dragstart", (e) => e.preventDefault());

  put(bounds() ? bounds().maxX * 0.92 : 0, bounds() ? bounds().maxY * 0.8 : 0);
  schedule(2500);
}

let introWasFullscreen = false;

function openIntro() {
  if (!INTRO_PLAYER || !INTRO_VIDEO) return;
  INTRO_PLAYER.hidden = false;
  if (OS) OS.inert = true;
  INTRO_CLOSE?.focus({ preventScroll: true });
  const fullscreenRequest = INTRO_PLAYER.requestFullscreen?.({ navigationUI: "hide" });
  fullscreenRequest?.catch?.(() => {});
  INTRO_VIDEO.play().catch(() => {});
}

function closeIntro() {
  if (!INTRO_PLAYER || !INTRO_VIDEO) return;
  INTRO_VIDEO.pause();
  INTRO_PLAYER.hidden = true;
  if (OS) OS.inert = false;
  introWasFullscreen = false;
  if (document.fullscreenElement && INTRO_PLAYER.contains(document.fullscreenElement)) {
    document.exitFullscreen?.().catch?.(() => {});
  }
}

function initIntro() {
  if (!INTRO_PLAYER || !INTRO_VIDEO) return;
  INTRO_CLOSE?.addEventListener("click", closeIntro);
  INTRO_VIDEO.addEventListener("ended", closeIntro);
  document.addEventListener("fullscreenchange", () => {
    const active = document.fullscreenElement;
    if (INTRO_PLAYER.hidden) {
      if (active && INTRO_PLAYER.contains(active)) document.exitFullscreen?.().catch?.(() => {});
      return;
    }
    if (active && INTRO_PLAYER.contains(active)) {
      introWasFullscreen = true;
    } else if (!active && introWasFullscreen) {
      closeIntro();
    }
  });
}

function clearCurseTimers() {
  curseTimers.forEach(clearTimeout);
  curseTimers = [];
}

function closeCurse() {
  if (!CURSE) return;
  clearCurseTimers();
  CURSE.hidden = true;
  CURSE.classList.remove("is-cracked", "is-angry", "is-speaking");
}

function openCatFromCurse() {
  closeCurse();
  openWin(winFor("catcam"));
}

function triggerCurse() {
  if (curseTriggered || !CURSE) return;
  curseTriggered = true;
  clearTimeout(sayTimer);
  if (SAY) SAY.hidden = true;
  CURSE.hidden = false;
  CURSE.classList.add("is-cracked");
  CURSE_SKIP?.focus({ preventScroll: true });

  const crackMs = reducedMotion.matches ? 350 : 1800;
  const speakMs = reducedMotion.matches ? 650 : 3000;
  const openMs = reducedMotion.matches ? 1400 : 7200;
  curseTimers = [
    setTimeout(() => {
      CURSE.classList.remove("is-cracked");
      CURSE.classList.add("is-angry");
    }, crackMs),
    setTimeout(() => CURSE.classList.add("is-speaking"), speakMs),
    setTimeout(openCatFromCurse, openMs),
  ];
}

function initCurse() {
  if (!CURSE) return;
  CURSE_SKIP?.addEventListener("click", closeCurse);
  CURSE_BECOME?.addEventListener("click", openCatFromCurse);
  if (isLocalPreview() && new URLSearchParams(location.search).has("curse-preview")) {
    setTimeout(triggerCurse, 1400);
  }
}

function initBuddy() {
  if (!BEAR) return;
  initDrift();
  BEAR.addEventListener("click", () => {
    if (beingThrown) {
      beingThrown = false;
      return;
    }
    say(TIPS[tip]);
    tip = (tip + 1) % TIPS.length;
  });
  const greet = () => {
    if (document.documentElement.classList.contains("is-booting")) setTimeout(greet, 400);
    else setTimeout(() => say(greeting(), 6000), 600);
  };
  greet();
}

/* ------------------------------------------------------------- copy email */

function initCopyEmail() {
  document.querySelectorAll("a[data-copyable]").forEach((link) => {
    const address = link.getAttribute("href").replace(/^mailto:/i, "");
    const item = link.closest(".contact__item");
    if (!address || !item) return;

    const button = document.createElement("button");
    button.type = "button";
    button.className = "contact__copy";
    button.textContent = "Copy";
    button.setAttribute("aria-label", `Copy email address ${address}`);

    let timer = null;
    button.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(address);
      } catch {
        return;
      }
      button.dataset.state = "copied";
      button.textContent = "Copied ✓";
      say("Copied! Talk soon.");
      clearTimeout(timer);
      timer = setTimeout(() => {
        delete button.dataset.state;
        button.textContent = "Copy";
      }, 2500);
    });

    item.appendChild(button);
  });
}

/* ------------------------------------------------------------------- init */

if (SCREEN && TASKS && START && START_MENU && WINS.length > 0) {
  WINS.forEach(setupWin);
  initBoot();
  initLinks();
  initStart();
  initClock();
  initBuddy();
  initCurse();
  initIntro();
  initKeyboard();
  initCopyEmail();

  const deepId = hashId(location.hash) || document.body.dataset.pageWindow;
  const deepLink = winFor(deepId);
  const works = document.getElementById("works");
  const hello = document.getElementById("hello");
  if (works && works !== deepLink) openWin(works, { focus: false });
  if (hello && (!deepLink || compact.matches === false)) openWin(hello, { focus: false });
  if (deepLink) openWin(deepLink, { target: document.getElementById(deepId) });
  else history.replaceState(null, "", "/" + location.search);
  buddyReady = true;
}
