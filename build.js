#!/usr/bin/env node
"use strict";

/*
 * build.js — zero-dependency static build for the portfolio.
 *
 * Reads content.json + template.html, writes index.html.
 * Run: node build.js
 *
 * Rules (see README.md):
 *  - Every interpolated value is HTML-escaped.
 *  - Empty / missing optional fields render as absent.
 *  - Empty arrays hide their whole section.
 *  - Validation fails loudly, naming the offending field.
 *  - Hand-editing tolerated: UTF-8 BOM and trailing commas are stripped.
 */

const fs = require("fs");
const path = require("path");

const ROOT = __dirname;
const CONTENT_PATH = path.join(ROOT, "content.json");
const TEMPLATE_PATH = path.join(ROOT, "template.html");
const OUTPUT_PATH = path.join(ROOT, "index.html");

/* ---------------------------------------------------------------- escaping */

function esc(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const SAFE_SCHEMES = new Set(["http", "https", "mailto", "tel"]);

/** Returns an escaped href, or null (with a warning) for unsafe schemes. */
function escAttrUrl(value, field) {
  const raw = String(value).trim();
  // Browsers strip tabs/newlines anywhere and leading C0 controls/spaces before
  // parsing, so "java\tscript:" would otherwise slip past the scheme check.
  if (/[\u0000-\u001f\u007f]/.test(raw)) {
    warn(`${field}: dropped URL containing control characters (${JSON.stringify(raw)})`);
    return null;
  }
  const normalized = raw.replace(/[\u0000-\u0020\u007f]/g, "");
  const schemeMatch = normalized.match(/^([a-zA-Z][a-zA-Z0-9+.-]*):/);
  if (schemeMatch) {
    const scheme = schemeMatch[1].toLowerCase();
    if (!SAFE_SCHEMES.has(scheme)) {
      warn(`${field}: dropped unsafe URL scheme "${scheme}:" (${raw})`);
      return null;
    }
  }
  return esc(raw);
}

/* ----------------------------------------------------------------- logging */

const warnings = [];
function warn(msg) {
  warnings.push(`  warning: ${msg}`);
}

/* -------------------------------------------------------------- validation */

const errors = [];
function err(field, msg) {
  errors.push(`  content.json: ${field} — ${msg}`);
}

function isNonEmptyString(v) {
  return typeof v === "string" && v.trim().length > 0;
}

function optString(field, v) {
  if (v !== undefined && v !== null && typeof v !== "string") {
    err(field, `expected a string, got ${JSON.stringify(v)}`);
    return false;
  }
  return true;
}

function optStringArray(field, v) {
  if (v === undefined || v === null) return true;
  if (!Array.isArray(v)) {
    err(field, `expected an array of strings, got ${JSON.stringify(v)}`);
    return false;
  }
  v.forEach((item, i) => {
    if (!isNonEmptyString(item)) {
      err(`${field}[${i}]`, `expected a non-empty string, got ${JSON.stringify(item)}`);
    }
  });
  return true;
}

function validateArraySection(name, value, checkItem) {
  if (value === undefined || value === null) return; // absent = hidden section
  if (!Array.isArray(value)) {
    err(name, `expected an array, got ${JSON.stringify(value)}`);
    return;
  }
  value.forEach((item, i) => {
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      err(`${name}[${i}]`, "expected an object");
      return;
    }
    checkItem(item, i);
  });
}

function validate(content) {
  // player — required
  if (typeof content.player !== "object" || content.player === null) {
    err("player", "missing (required object with name, class)");
  } else {
    const p = content.player;
    if (!isNonEmptyString(p.name)) err("player.name", "missing (required non-empty string)");
    if (!isNonEmptyString(p.class)) err("player.class", "missing (required non-empty string)");
    optString("player.tagline", p.tagline);
    optString("player.location", p.location);
    optString("player.resumeUrl", p.resumeUrl);
    optString("player.availabilityNote", p.availabilityNote);
    if (p.available !== undefined && p.available !== null && typeof p.available !== "boolean") {
      err("player.available", `must be true or false, got ${JSON.stringify(p.available)}`);
    }
  }

  // stats[]
  validateArraySection("stats", content.stats, (s, i) => {
    if (!isNonEmptyString(s.skill)) err(`stats[${i}].skill`, "missing (required non-empty string)");
    if (!Number.isInteger(s.level) || s.level < 1 || s.level > 5) {
      err(`stats[${i}].level`, `must be an integer 1–5, got ${JSON.stringify(s.level)}`);
    }
    optString(`stats[${i}].note`, s.note);
  });

  // quests[]
  validateArraySection("quests", content.quests, (q, i) => {
    if (!isNonEmptyString(q.title)) err(`quests[${i}].title`, "missing (required non-empty string)");
    // objective is required UNLESS the quest gives a full STAR breakdown instead.
    const hasStar = ["situation", "task", "action", "result"].every((k) => isNonEmptyString(q[k]));
    if (!hasStar) {
      if (!isNonEmptyString(q.objective)) {
        err(`quests[${i}].objective`, "missing (required unless situation/task/action/result are all provided)");
      }
    } else {
      optString(`quests[${i}].objective`, q.objective);
    }
    optString(`quests[${i}].situation`, q.situation);
    optString(`quests[${i}].task`, q.task);
    optString(`quests[${i}].action`, q.action);
    optString(`quests[${i}].result`, q.result);
    if (q.id !== undefined && q.id !== null && q.id !== "") {
      if (typeof q.id !== "string" || !/^[a-zA-Z0-9_-]+$/.test(q.id)) {
        err(`quests[${i}].id`, `letters, numbers, hyphens and underscores only, got ${JSON.stringify(q.id)}`);
      }
    }
    optString(`quests[${i}].status`, q.status);
    optString(`quests[${i}].era`, q.era);
    // party: non-empty string OR array of non-empty strings
    if (q.party !== undefined && q.party !== null && q.party !== "") {
      if (typeof q.party === "string") {
        if (!isNonEmptyString(q.party)) err(`quests[${i}].party`, "expected a non-empty string");
      } else {
        optStringArray(`quests[${i}].party`, q.party);
      }
    }
    optStringArray(`quests[${i}].loot`, q.loot);
    // xp: outcome text (string) or a number — empty string renders absent
    if (q.xp !== undefined && q.xp !== null && q.xp !== "") {
      if (typeof q.xp !== "string" && typeof q.xp !== "number") {
        err(`quests[${i}].xp`, `expected a string or number, got ${JSON.stringify(q.xp)}`);
      }
    }
    optString(`quests[${i}].link`, q.link);
  });

  // worldMap[]
  validateArraySection("worldMap", content.worldMap, (m, i) => {
    if (!isNonEmptyString(m.year) && typeof m.year !== "number") {
      err(`worldMap[${i}].year`, "missing (required string or number)");
    }
    if (!isNonEmptyString(m.title)) err(`worldMap[${i}].title`, "missing (required non-empty string)");
    optString(`worldMap[${i}].note`, m.note);
  });

  // currentQuest — optional object; note (or description) required when present
  if (content.currentQuest !== undefined && content.currentQuest !== null) {
    const c = content.currentQuest;
    if (typeof c !== "object" || Array.isArray(c)) {
      err("currentQuest", "expected an object");
    } else {
      if (!isNonEmptyString(c.title)) err("currentQuest.title", "missing (required non-empty string)");
      if (!isNonEmptyString(c.note) && !isNonEmptyString(c.description)) {
        err("currentQuest.note", "missing (required non-empty string)");
      }
      if (c.available !== undefined && c.available !== null && typeof c.available !== "boolean") {
        err("currentQuest.available", `must be true or false, got ${JSON.stringify(c.available)}`);
      }
      if (c.platforms !== undefined && c.platforms !== null) {
        if (!Array.isArray(c.platforms)) {
          err("currentQuest.platforms", `expected an array, got ${JSON.stringify(c.platforms)}`);
        } else {
          c.platforms.forEach((platform, i) => {
            if (typeof platform !== "object" || platform === null || Array.isArray(platform)) {
              err(`currentQuest.platforms[${i}]`, "expected an object");
              return;
            }
            if (!isNonEmptyString(platform.name)) err(`currentQuest.platforms[${i}].name`, "missing (required non-empty string)");
            if (!isNonEmptyString(platform.status)) err(`currentQuest.platforms[${i}].status`, "missing (required non-empty string)");
            optString(`currentQuest.platforms[${i}].link`, platform.link);
            optString(`currentQuest.platforms[${i}].action`, platform.action);
            optString(`currentQuest.platforms[${i}].store`, platform.store);
            if (platform.icon !== undefined && !["play", "apple"].includes(platform.icon)) {
              err(`currentQuest.platforms[${i}].icon`, `expected "play" or "apple", got ${JSON.stringify(platform.icon)}`);
            }
            if (platform.state !== undefined && !["available", "waiting"].includes(platform.state)) {
              err(`currentQuest.platforms[${i}].state`, `expected "available" or "waiting", got ${JSON.stringify(platform.state)}`);
            }
          });
        }
      }
    }
  }

  // languages[]
  validateArraySection("languages", content.languages, (l, i) => {
    if (!isNonEmptyString(l.name)) err(`languages[${i}].name`, "missing (required non-empty string)");
    if (!isNonEmptyString(l.level)) err(`languages[${i}].level`, "missing (required non-empty string, e.g. \"Native\")");
  });

  // contact[]
  validateArraySection("contact", content.contact, (c, i) => {
    if (!isNonEmptyString(c.label)) err(`contact[${i}].label`, "missing (required non-empty string)");
    if (!isNonEmptyString(c.url) && !isNonEmptyString(c.href)) {
      err(`contact[${i}].url`, "missing (required non-empty string)");
    }
    optString(`contact[${i}].value`, c.value);
  });
}

/* ---------------------------------------------------------------- getters */

function get(obj, dottedPath) {
  return dottedPath.split(".").reduce((acc, key) => {
    if (acc === undefined || acc === null) return undefined;
    return acc[key];
  }, obj);
}

/* --------------------------------------------------------------- renderers */

/** Stable view id for a work: "work-<id>", or "work-<n>" when id is absent. */
function workId(q, i) {
  return isNonEmptyString(q.id) ? `work-${q.id}` : `work-${i + 1}`;
}

function renderStat(s) {
  const cells = Array.from({ length: 5 }, (_, k) =>
    `<i${k < s.level ? ' class="on"' : ""}></i>`
  ).join("");
  const note = isNonEmptyString(s.note)
    ? `\n          <span class="stat__note">${esc(s.note)}</span>`
    : "";
  return [
    `        <li class="stat">`,
    `          <span class="stat__name">${esc(s.skill)}</span>`,
    `          <span class="stat__bar" role="img" aria-label="Level ${s.level} of 5">${cells}</span>${note}`,
    `        </li>`,
  ].join("\n");
}

/** Folder icon for a work in the "My Works" window. */
function renderQuestMenu(q, i) {
  const id = workId(q, i);
  const era = isNonEmptyString(q.era)
    ? `\n            <span class="menu__meta">${esc(q.era)}</span>`
    : "";
  return [
    `        <li>`,
    `          <a class="menu__item folder" href="#${esc(id)}" data-view="${esc(id)}">`,
    `            <span class="folder__icon" aria-hidden="true"><span class="menu__key">${i + 1}</span></span>`,
    `            <span class="menu__label">${esc(q.title)}</span>${era}`,
    `          </a>`,
    `        </li>`,
  ].join("\n");
}

/** Note Pad window for a work. */
function renderQuest(q, i) {
  const id = workId(q, i);
  const fileName = (isNonEmptyString(q.id) ? q.id : `work-${i + 1}`).toLowerCase();

  const eraBits = [];
  if (isNonEmptyString(q.era)) eraBits.push(esc(q.era));
  if (isNonEmptyString(q.status)) eraBits.push(`<span class="doc__status">${esc(q.status)}</span>`);
  const era = eraBits.length > 0
    ? `\n        <p class="doc__era">${eraBits.join(" ")}</p>`
    : "";

  const hasStar = ["situation", "task", "action", "result"].every((k) => isNonEmptyString(q[k]));
  let body;
  if (hasStar) {
    const rows = [
      ["Situation", q.situation],
      ["Task", q.task],
      ["Action", q.action],
      ["Result", q.result],
    ].map(([label, text]) =>
      `          <div class="doc__row">\n` +
      `            <dt>${label}</dt>\n` +
      `            <dd>${esc(text)}</dd>\n` +
      `          </div>`
    );
    body = `\n        <dl class="doc__star">\n${rows.join("\n")}\n        </dl>`;
  } else {
    body = `\n        <p class="doc__objective">${esc(q.objective)}</p>`;
  }

  const metaRows = [];
  const hasParty =
    isNonEmptyString(q.party) || (Array.isArray(q.party) && q.party.length > 0);
  if (hasParty) {
    const partyText = Array.isArray(q.party) ? q.party.map(esc).join(" · ") : esc(q.party);
    metaRows.push(
      `          <div class="doc__row">\n` +
      `            <dt>Role</dt>\n` +
      `            <dd>${partyText}</dd>\n` +
      `          </div>`
    );
  }
  if (Array.isArray(q.loot) && q.loot.length > 0) {
    const tags = q.loot.map((item) => `              <li class="tag">${esc(item)}</li>`).join("\n");
    metaRows.push(
      `          <div class="doc__row">\n` +
      `            <dt>Skills</dt>\n` +
      `            <dd>\n              <ul class="tags">\n${tags}\n              </ul>\n            </dd>\n` +
      `          </div>`
    );
  }
  if (isNonEmptyString(q.xp) || typeof q.xp === "number") {
    const xpText =
      typeof q.xp === "number" ? `${Math.round(q.xp).toLocaleString("en-US")} XP` : q.xp;
    metaRows.push(
      `          <div class="doc__row">\n` +
      `            <dt>Impact</dt>\n` +
      `            <dd class="doc__impact">${esc(xpText)}</dd>\n` +
      `          </div>`
    );
  }
  const meta = metaRows.length > 0
    ? `\n        <dl class="doc__meta">\n${metaRows.join("\n")}\n        </dl>`
    : "";

  const href = isNonEmptyString(q.link) ? escAttrUrl(q.link, "quests[].link") : null;
  const link = href
    ? `\n          <a class="btn" href="${href}" target="_blank" rel="noopener">Open project ↗</a>`
    : "";

  return [
    `      <article class="win win--notepad doc" id="${esc(id)}" data-win data-title="${esc(fileName)}.txt" aria-labelledby="${esc(id)}-title">`,
    `        <header class="win__bar">`,
    `          <span class="win__title doc__path">${esc(fileName)}.txt — Note Pad</span>`,
    `          <a class="win__x" href="#works" aria-label="Close">✕</a>`,
    `        </header>`,
    `        <div class="win__menubar" aria-hidden="true"><span>File</span><span>Edit</span><span>Format</span><span>View</span><span>Help</span></div>`,
    `        <div class="win__body">`,
    `        <h2 class="doc__title" id="${esc(id)}-title" tabindex="-1">${esc(q.title)}</h2>${era}${body}${meta}`,
    `        <p class="doc__actions">`,
    `          <a class="btn btn--back" href="#works">← Back to My Works</a>${link}`,
    `        </p>`,
    `        </div>`,
    `      </article>`,
  ].join("\n");
}

function renderMapNode(m) {
  const note = isNonEmptyString(m.note)
    ? `\n            <span class="log__note">${esc(m.note)}</span>`
    : "";
  return [
    `        <li class="log__row">`,
    `          <span class="log__year">${esc(m.year)}</span>`,
    `          <span class="log__body">`,
    `            <span class="log__title">${esc(m.title)}</span>${note}`,
    `          </span>`,
    `        </li>`,
  ].join("\n");
}

const PLATFORM_ICONS = {
  play: `<svg class="platform__icon" viewBox="0 0 24 24" aria-hidden="true"><path fill="#00d2ff" d="M4.7 2.4v19.2l8.3-9.6z"/><path fill="#00f076" d="M4.7 2.4l11.9 6.9-3.6 2.7z"/><path fill="#ffce00" d="M16.6 9.3l4 2.3c.6.35.6 1.22 0 1.57l-4 2.3-3.6-2.7z"/><path fill="#ff3a44" d="M4.7 21.6l11.9-6.9-3.6-2.7z"/></svg>`,
  apple: `<svg class="platform__icon" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12.152 6.896c-.948 0-2.415-1.078-3.96-1.04-2.04.027-3.91 1.183-4.961 3.014-2.117 3.675-.546 9.103 1.519 12.09 1.013 1.454 2.208 3.09 3.792 3.03 1.52-.065 2.09-.987 3.935-.987 1.831 0 2.35.987 3.96.948 1.637-.026 2.676-1.48 3.676-2.948 1.156-1.688 1.636-3.325 1.662-3.415-.039-.013-3.182-1.221-3.22-4.857-.026-3.04 2.48-4.494 2.597-4.559-1.429-2.09-3.623-2.324-4.39-2.376-2-.156-3.675 1.09-4.61 1.09zM15.53 3.83c.843-1.012 1.4-2.427 1.245-3.83-1.207.052-2.662.805-3.532 1.818-.78.896-1.454 2.338-1.273 3.714 1.338.104 2.715-.688 3.559-1.702z"/></svg>`,
};

function renderCurrentPlatforms(platforms) {
  if (!Array.isArray(platforms) || platforms.length === 0) return "";
  const items = platforms.map((platform, index) => {
    const state = platform.state === "available" ? "available" : "waiting";
    const href = isNonEmptyString(platform.link)
      ? escAttrUrl(platform.link, `currentQuest.platforms[${index}].link`)
      : null;
    const action = isNonEmptyString(platform.action) ? platform.action : platform.status;
    const store = isNonEmptyString(platform.store) ? platform.store : platform.name;
    const icon = PLATFORM_ICONS[platform.icon] || "";
    const content = [
      icon,
      `<span class="platform__text"><span class="platform__action">${esc(action)}</span><span class="platform__store">${esc(store)}</span></span>`,
    ].join("");
    const inner = href
      ? `<a class="platform platform--${state} platform__link" href="${href}" target="_blank" rel="noopener">${content}</a>`
      : `<span class="platform platform--${state}">${content}</span>`;
    return [
      `          <li>`,
      `            ${inner}`,
      `          </li>`,
    ].join("\n");
  }).join("\n");
  return [
    `        <ul class="platforms" aria-label="Platform availability">`,
    items,
    `        </ul>`,
  ].join("\n");
}

function renderCurrentQuest(c, player) {
  // Availability flag lives on player; currentQuest.available is the fallback.
  const available =
    typeof player.available === "boolean"
      ? player.available
      : typeof c.available === "boolean"
        ? c.available
        : null;
  let status = "";
  if (available !== null) {
    const stateClass = available ? "status status--open" : "status status--closed";
    const stateText = available ? "Available for new work" : "Not available right now";
    const note =
      available && isNonEmptyString(player.availabilityNote)
        ? ` <span class="status__note">— ${esc(player.availabilityNote)}</span>`
        : "";
    status = `        <p class="${stateClass}"><span class="status__dot" aria-hidden="true"></span>${stateText}${note}</p>\n`;
  }
  const body = isNonEmptyString(c.note) ? c.note : c.description;
  const platforms = `\n${renderCurrentPlatforms(c.platforms)}`;
  const href = isNonEmptyString(c.link) ? escAttrUrl(c.link, "currentQuest.link") : null;
  const visit = href
    ? `\n        <p class="current__link"><a class="btn" href="${href}" target="_blank" rel="noopener">Visit ${esc(c.link.replace(/^https?:\/\//, "").replace(/\/$/, ""))} ↗</a></p>`
    : "";
  return [
    `${status}        <p class="current"><span class="current__label">Now building:</span> <span class="current__title">${esc(c.title)}</span></p>`,
    `        <p class="current__desc">${esc(body)}</p>${platforms}${visit}`,
  ].join("\n");
}

function renderLanguage(l) {
  return [
    `        <li class="lang">`,
    `          <span class="lang__name">${esc(l.name)}</span>`,
    `          <span class="lang__level">${esc(l.level)}</span>`,
    `        </li>`,
  ].join("\n");
}

/** Derives display text for a contact row when `value` is absent. */
function contactDisplayValue(rawUrl) {
  const raw = String(rawUrl).trim();
  if (/^mailto:/i.test(raw)) return raw.replace(/^mailto:/i, "");
  if (/^tel:/i.test(raw)) return raw.replace(/^tel:/i, "");
  return raw.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/$/, "");
}

function renderContact(c) {
  const rawUrl = isNonEmptyString(c.url) ? c.url : c.href;
  const href = escAttrUrl(rawUrl, "contact[].url");
  const display = isNonEmptyString(c.value) ? c.value : contactDisplayValue(rawUrl);
  if (!href) {
    // Unsafe URL dropped: render the label as text, never a broken link.
    return [
      `        <li class="contact__item">`,
      `          <span class="contact__label">${esc(c.label)}</span>`,
      `          <span class="contact__value">${esc(display)}</span>`,
      `        </li>`,
    ].join("\n");
  }
  const isMail = href.startsWith("mailto:");
  const copyable = isMail ? ` data-copyable` : "";
  const external = /^https?:/i.test(href) ? ` target="_blank" rel="noopener"` : "";
  return [
    `        <li class="contact__item">`,
    `          <span class="contact__label">${esc(c.label)}</span>`,
    `          <a class="contact__link" href="${href}"${copyable}${external}>${esc(display)}</a>`,
    `        </li>`,
  ].join("\n");
}

/* ------------------------------------------------------------------ engine */

/** Entry for a work in the taskbar's Start menu. */
function renderQuestStart(q, i) {
  const id = workId(q, i);
  return [
    `            <li>`,
    `              <a class="start-menu__item" href="#${esc(id)}"><span class="ico ico--doc ico--sm" aria-hidden="true"></span><span>${esc(q.title)}</span></a>`,
    `            </li>`,
  ].join("\n");
}

function build(template, content) {
  const computed = {
    "meta.description": isNonEmptyString(get(content, "player.tagline"))
      ? get(content, "player.tagline")
      : `${get(content, "player.name") || ""} — ${get(content, "player.class") || ""}`.trim(),
    year: String(new Date().getFullYear()),
    worksCount: String((content.quests || []).length),
  };

  let html = template;

  // 0. "Now building" card links to the current project when it has a safe link.
  const cq = content.currentQuest || {};
  const cqHref = isNonEmptyString(cq.link) ? escAttrUrl(cq.link, "currentQuest.link") : null;
  html = html
    .replace(/{{@buildLinkAttrs}}/g, cqHref ? `href="${cqHref}" target="_blank" rel="noopener"` : `href="#about"`)
    .replace(/{{@buildArrow}}/g, cqHref ? "↗" : "▸")
    .replace(/<!--\s*@slot:helloPlatforms\s*-->/g, () => renderCurrentPlatforms(cq.platforms));

  // 1. Optional regions: kept only when the value is a non-empty string.
  html = html.replace(
    /<!--\s*@optional:([\w.]+)\s*-->([\s\S]*?)<!--\s*\/@optional:\1\s*-->/g,
    (match, pathExpr, inner) => {
      const value = get(content, pathExpr);
      return isNonEmptyString(value) ? inner : "";
    }
  );

  // 2. Sections. Empty / missing arrays remove the whole marked region.
  html = html.replace(
    /<!--\s*@section:(\w+)\s*-->([\s\S]*?)<!--\s*\/@section:\1\s*-->/g,
    (match, key, inner) => {
      const value = content[key];

      if (key === "currentQuest") {
        if (typeof value !== "object" || value === null || Array.isArray(value)) return "";
        return inner.replace(/<!--\s*@slot:currentQuest\s*-->/g, () =>
          renderCurrentQuest(value, content.player || {})
        );
      }

      if (!Array.isArray(value) || value.length === 0) return "";
      const renderItem = ITEM_RENDERERS[key];
      if (!renderItem) {
        warn(`@section:${key} has no item renderer — section dropped`);
        return "";
      }
      // `@items:key` uses the key's renderer; `@items:key.variant` uses "key.variant".
      return inner.replace(
        new RegExp(`<!--\\s*@items:${key}(?:\\.(\\w+))?\\s*-->`, "g"),
        (m, variant) => {
          const render = variant ? ITEM_RENDERERS[`${key}.${variant}`] : renderItem;
          if (!render) {
            warn(`@items:${key}.${variant} has no item renderer — dropped`);
            return "";
          }
          return value.map(render).join("\n");
        }
      );
    }
  );

  // 3. Scalar tokens — escaped, always.
  html = html.replace(/{{\s*([\w.]+)\s*}}/g, (match, pathExpr) => {
    if (Object.prototype.hasOwnProperty.call(computed, pathExpr)) {
      return esc(computed[pathExpr]);
    }
    const value = get(content, pathExpr);
    if (value === undefined || value === null) {
      warn(`token {{${pathExpr}}} resolved to nothing — rendered empty`);
      return "";
    }
    return esc(value);
  });

  return html;
}

const ITEM_RENDERERS = {
  stats: renderStat,
  quests: renderQuest,
  "quests.menu": renderQuestMenu,
  "quests.start": renderQuestStart,
  worldMap: renderMapNode,
  languages: renderLanguage,
  contact: renderContact,
};

/* --------------------------------------------------------------------- main */

function main() {
  let raw;
  try {
    raw = fs.readFileSync(CONTENT_PATH, "utf8");
  } catch (e) {
    console.error(`build failed: cannot read content.json (${e.message})`);
    process.exit(1);
  }

  let content;
  try {
    // Hand-editing tolerance: strip UTF-8 BOM and trailing commas.
    content = JSON.parse(
      raw.replace(/^﻿/, "").replace(/,(\s*[}\]])/g, "$1")
    );
  } catch (e) {
    console.error(`build failed: content.json is not valid JSON — ${e.message}`);
    process.exit(1);
  }

  validate(content);
  if (errors.length > 0) {
    console.error(`build failed: content.json has ${errors.length} problem(s):\n`);
    errors.forEach((e) => console.error(e));
    process.exit(1);
  }

  const template = fs.readFileSync(TEMPLATE_PATH, "utf8");
  const html = build(template, content);

  fs.writeFileSync(OUTPUT_PATH, html);

  const counts = [
    `${(content.stats || []).length} stats`,
    `${(content.quests || []).length} quests`,
    `${(content.worldMap || []).length} map nodes`,
    `${(content.languages || []).length} languages`,
    `${(content.contact || []).length} contacts`,
  ].join(" · ");
  console.log(`built index.html (${counts})`);
  warnings.forEach((w) => console.warn(w));
}

main();
