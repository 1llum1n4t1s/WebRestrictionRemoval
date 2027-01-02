"use strict";

(() => {
  if (globalThis.__cpaVideoPlace) return;

  const MARK = "--cpa-own";
  const BAKED = "--cpa-baked";
  const PAST_LIMIT = 200;
  const MARKED = `video[style*="--cpa-"]`;
  const PLACE_PROPS = ["rotate", "scale", "translate", "clip-path"];
  const IDLE_MS = 250;
  const ACTIVE_MS = 500;
  const PROBE_MS = 2000;
  const SITE_PROPS = ["translate", "rotate", "scale"];
  const WAKE_EVENTS = ["transitionrun", "animationstart", "pointerover", "fullscreenchange"];
  const entries = new Map();
  const pastValues = new WeakMap();
  const absorbed = new WeakMap();
  let timer = 0;
  let frame = 0;
  let isSettling = false;
  const detached = new Set();
  let activeUntil = 0;
  let copiesCheckedAt = 0;
  let resizeObserver = null;
  let styleObserver = null;

  const round = (value) => Math.round(value * 10000) / 10000 + 0;
  const isSet = (value) => typeof value === "string" && value !== "" && value !== "none";

  function parseMatrix(text) {
    const match = /^matrix(3d)?\(([^)]*)\)$/.exec(text ?? "");
    const n = match ? match[2].split(",").map(Number) : [];
    if (!n.length || !n.every(Number.isFinite)) return { a: 1, b: 0, c: 0, d: 1, x: 0, y: 0 };
    return match[1] ? { a: n[0], b: n[1], c: n[4], d: n[5], x: n[12], y: n[13], depthX: n[2], depthY: n[6] } : { a: n[0], b: n[1], c: n[2], d: n[3], x: n[4], y: n[5] };
  }

  function splitValues(text) {
    return isSet(text) ? text.match(/(?:[^\s(]|\((?:[^()]|\([^()]*\))*\))+/g) ?? [] : [];
  }

  const readInline = (video, prop) => [video.style.getPropertyValue(prop), video.style.getPropertyPriority(prop)];

  function restoreProperty(video, prop, [value, priority]) {
    if (value) video.style.setProperty(prop, value, priority);
    else video.style.removeProperty(prop);
  }

  function readMark(video) {
    try {
      const entries = Object.entries(JSON.parse(readInline(video, MARK)[0]));
      return Object.fromEntries(entries.filter(([prop, item]) =>
        PLACE_PROPS.includes(prop) && Array.isArray(item) && item.length === 4 && item.every((text) => typeof text === "string")));
    } catch {
      return {};
    }
  }

  const isOwn = (video, mark, prop) => Boolean(mark[prop]) && readInline(video, prop).every((text, i) => text === mark[prop][i + 2]);

  function writeInline(video, values) {
    const mark = readMark(video);
    const next = {};
    for (const prop of PLACE_PROPS) {
      const own = isOwn(video, mark, prop);
      const saved = own ? mark[prop].slice(0, 2) : readInline(video, prop);
      if (values[prop]) {
        video.style.setProperty(prop, values[prop], "important");
        next[prop] = [...saved, ...readInline(video, prop)];
      } else if (own) {
        restoreProperty(video, prop, saved);
      }
    }
    if (Object.keys(next).length) video.style.setProperty(MARK, JSON.stringify(next));
    else video.style.removeProperty(MARK);
  }

  function restoreMarked(video) {
    if (!readInline(video, MARK)[0]) return;
    const mark = readMark(video);
    const isUnabsorbed = SITE_PROPS.some((prop) => isOwn(video, mark, prop)) && !readBaked(video)?.isBaked;
    writeInline(video, {});
    if (!absorbed.has(video) && (isUnabsorbed || !SITE_PROPS.every((prop) => isNone(video, prop)))) dropBaked(video);
  }

  const isDistinctive = (prop, value) => /\.\d{3}/.test(value) || (prop === "translate" && (value.match(/\d*\.?\d+px/g) ?? []).filter((text) => Number.parseFloat(text)).length > 1);

  function rememberPast(video) {
    const past = pastValues.get(video) ?? new Map();
    pastValues.set(video, past);
    for (const [prop, [value, priority, applied]] of Object.entries(readMark(video))) {
      if (!isDistinctive(prop, applied)) continue;
      const key = `${prop}:${applied}`;
      past.delete(key);
      past.set(key, [value, priority]);
      if (past.size > PAST_LIMIT) past.delete(past.keys().next().value);
    }
  }

  function dropReturnedValues(video) {
    for (const prop of SITE_PROPS) {
      const [value, priority] = readInline(video, prop);
      const saved = value && !priority ? pastValues.get(video)?.get(`${prop}:${value}`) : null;
      if (saved) restoreProperty(video, prop, saved);
    }
  }

  const isNone = (video, prop) => readInline(video, prop).join() === "none,";
  const NOTHING_BAKED = Object.freeze({ angle: 0, scaleX: 1, scaleY: 1, shiftX: 0, shiftY: 0, driftX: 0, driftY: 0 });
  const SETTLE_MS = 40;
  const SETTLE_CHECK_MS = 60;
  const isNear = (one, other) => Math.abs(one - other) < 0.002;

  const packPlan = ({ siteTurn, linear, depth, width, height, centerX, centerY, applied }, isBaked) => JSON.stringify([
    Number(isBaked), siteTurn, linear.a, linear.b, linear.c, linear.d, ...depth, width, height, centerX, centerY,
    applied.angle, applied.scaleX, applied.scaleY, applied.shiftX, applied.shiftY,
  ]);

  function readBaked(video) {
    try {
      const numbers = JSON.parse(readInline(video, BAKED)[0]);
      if (numbers.length !== 17 || !numbers.every(Number.isFinite)) return null;
      const [isBaked, siteTurn, a, b, c, d, depthX, depthY, width, height, centerX, centerY, angle, scaleX, scaleY, shiftX, shiftY] = numbers;
      if (scaleX <= 0 || scaleY <= 0) return null;
      const applied = { angle, scaleX, scaleY, shiftX, shiftY };
      return { isBaked: isBaked === 1, siteTurn, linear: { a, b, c, d }, depth: [depthX, depthY], width, height, centerX, centerY, applied, base: applied };
    } catch {
      return null;
    }
  }

  function savePlan(video, entry, values, isChanged) {
    if (absorbed.has(video)) return;
    if (!SITE_PROPS.some((prop) => values[prop])) {
      dropBaked(video);
      return;
    }
    const text = packPlan(entry.plan, false);
    if (isChanged || text === entry.planText || !readInline(video, BAKED)[0]) writeBaked(video, text);
    entry.planText = text;
  }

  function dropBaked(video) {
    absorbed.delete(video);
    if (readInline(video, BAKED)[0]) video.style.removeProperty(BAKED);
  }

  const writeBaked = (video, text) => {
    if (readInline(video, BAKED)[0] !== text) video.style.setProperty(BAKED, text);
  };

  function findAbsorbed(video, entry, transform) {
    const saved = absorbed.has(video) ? null : readBaked(video);
    if (saved?.isBaked) return saved;
    if (!SITE_PROPS.every((prop) => isNone(video, prop))) return null;
    if (!SITE_PROPS.some((prop) => entry.values?.[prop])) return saved;
    return transform === entry.transform ? null : { ...entry.plan, base: entry.plan.applied };
  }

  function noticeAbsorbed(video, entry) {
    const mark = readMark(video);
    const transform = video.style.getPropertyValue("transform");
    const isReplaced = transform !== entry.transform && SITE_PROPS.every((prop) => !isNone(video, prop) && !isOwn(video, mark, prop));
    if (!transform || isReplaced) {
      absorbed.delete(video);
    } else {
      const found = findAbsorbed(video, entry, transform);
      if (found) {
        absorbed.set(video, found);
        writeBaked(video, packPlan(found, true));
        watchStyle(video);
      }
    }
    if (transform !== entry.transform) entry.changedAt = performance.now();
    entry.transform = transform;
  }

  function turnLinear({ a, b, c, d }, angle) {
    const [left, top] = rotateVector(angle, a, b);
    const [right, bottom] = rotateVector(angle, c, d);
    return { a: left, b: top, c: right, d: bottom };
  }

  function remainingScale({ applied, linear, depth }, site, isResting) {
    const now = site.linear;
    const kept = (size, before, scale) => {
      if (before < 0.002) return size > 0 ? 1 : scale;
      if (isResting && isNear(size, 1) && !isNear(before * scale, 1)) return 1;
      return Math.min(Math.max(size / before, Math.min(1, scale)), Math.max(1, scale));
    };
    const isSideways = Math.abs(linear.b) > Math.abs(linear.a);
    const scales = [applied.scaleX, applied.scaleY];
    const [first, second] = isSideways ? scales.reverse() : scales;
    const remaining = [
      kept(Math.hypot(now.a, now.b, site.depth[0]), Math.hypot(linear.a, linear.b, depth[0]), first),
      kept(Math.hypot(now.c, now.d, site.depth[1]), Math.hypot(linear.c, linear.d, depth[1]), second),
    ];
    const [scaleX, scaleY] = isSideways ? remaining.reverse() : remaining;
    return { scaleX, scaleY };
  }

  const followsHalf = (size, offset) => Number(Math.round(size / 2) === Math.round(-offset));

  function remainingPose({ applied, linear, width, height, centerX, centerY, base }, site, transform) {
    const direction = (item) => Math.atan2(item.b, item.a) * 180 / Math.PI;
    const gap = (one, other) => Math.abs(((one - other) % 360 + 540) % 360 - 180);
    const turned = direction(site.linear) - direction(linear);
    const isMirrored = (item) => item.a * item.d - item.b * item.c < 0;
    const isAxisOnly = isMirrored(site.linear) !== isMirrored(linear) || applied.angle % 180 !== 0;
    const distance = (goal) => (isAxisOnly ? Math.min(gap(turned, goal), gap(turned, goal + 180)) : gap(turned, goal));
    const percents = /translate\((-?[\d.]+)%, *(-?[\d.]+)%\)/.exec(transform)?.slice(1).map(Number) ?? [];
    const keptShift = (now, before, shift, percent, sizeBefore, size) => {
      const isHalf = followsHalf(sizeBefore, before + shift);
      if (isHalf && percent !== undefined && percent !== -50) return 0;
      const moved = isHalf ? 0 : size * (percent ?? 0) / 100;
      return (now - moved - before) * Math.sign(shift) > 0.5 ? shift : 0;
    };
    const isFlat = Math.hypot(site.linear.a, site.linear.b) < 0.002;
    const isTurned = distance(applied.angle) <= distance(0) || distance(0) > 0.5;
    return {
      angle: isFlat ? base.angle : isTurned ? applied.angle : 0,
      shiftX: keptShift(site.centerX, centerX, applied.shiftX, percents[0], width, site.width),
      shiftY: keptShift(site.centerY, centerY, applied.shiftY, percents[1], height, site.height),
    };
  }

  function bakedBase(video, entry, site) {
    const held = absorbed.get(video);
    if (!held || site.isPlain) return NOTHING_BAKED;
    const isResting = performance.now() - entry.changedAt >= SETTLE_MS;
    const isTilted = Math.hypot(...site.depth) > 0.0001;
    held.base = { ...held.base, ...remainingScale(held, site, isResting), ...(isResting && !isTilted && remainingPose(held, site, entry.transform)) };
    const drift = (shift, center, before, size) => (shift ? (followsHalf(before, center) - followsHalf(before, center + shift)) * (before - size) / 2 : 0);
    return {
      ...held.base,
      driftX: drift(held.base.shiftX, held.centerX, held.width, site.width),
      driftY: drift(held.base.shiftY, held.centerY, held.height, site.height),
    };
  }

  function unbakeLinear(linear, base) {
    const { a, b, c, d } = turnLinear(linear, -base.angle);
    return { a: a / base.scaleX, b: b / base.scaleY, c: c / base.scaleX, d: d / base.scaleY };
  }

  const transitionsOf = (video) => (video.getAnimations?.() ?? []).filter((item) => item.transitionProperty);

  function movesByAnimation(video) {
    return (video.getAnimations?.() ?? []).some((item) => !item.transitionProperty && item.playState === "running" &&
      item.effect?.getKeyframes?.().some((keyframe) => SITE_PROPS.some((prop) => prop in keyframe)));
  }

  function siteValue(video, entry, style, prop) {
    if (isOwn(video, readMark(video), prop)) return entry.site[prop];
    const target = transitionsOf(video).find((item) => item.transitionProperty === prop)?.effect?.getKeyframes?.().at(-1)?.[prop];
    const value = target ?? style[prop];
    entry.site[prop] = isSet(value) ? value : "";
    return entry.site[prop];
  }

  function probeSite(video, entry) {
    const mark = readMark(video);
    const own = SITE_PROPS.filter((prop) => isOwn(video, mark, prop));
    const transitions = transitionsOf(video);
    const isOverdue = performance.now() - entry.probedAt >= Math.max(PROBE_MS * 2, ...transitions.map((item) => Number(item.effect?.getComputedTiming?.().endTime) || 0));
    if (own.length && transitions.length && !(isOverdue && transitions.every((item) => SITE_PROPS.includes(item.transitionProperty)))) return;
    entry.probe = movesByAnimation(video);
    entry.probedAt = performance.now();
    if (!own.length) return;
    const shorthand = readInline(video, "transition");
    const property = readInline(video, "transition-property");
    video.style.setProperty("transition-property", "none", "important");
    for (const prop of own) restoreProperty(video, prop, mark[prop].slice(0, 2));
    const style = getComputedStyle(video);
    for (const prop of own) entry.site[prop] = isSet(style[prop]) ? style[prop] : "";
    for (const prop of own) video.style.setProperty(prop, ...mark[prop].slice(2));
    void getComputedStyle(video).scale;
    restoreProperty(video, "transition-property", property);
    if (shorthand[0] && !property[0]) video.style.setProperty("transition", ...shorthand);
  }

  function pageState(video) {
    const parts = [window.innerWidth, window.innerHeight];
    for (let node = video; node; node = node.parentElement) {
      for (const { name, value } of node.attributes ?? []) {
        if (node !== video || (name !== "style" && !name.startsWith("data-cpa"))) parts.push(name, value);
      }
    }
    return parts.join("\n");
  }

  function readSite(video, entry) {
    const style = getComputedStyle(video);
    const width = video.offsetWidth;
    const height = video.offsetHeight;
    const scales = splitValues(siteValue(video, entry, style, "scale")).map(Number.parseFloat);
    const sx = scales[0] ?? 1;
    const sy = scales[1] ?? sx;
    const m = parseMatrix(style.transform);
    const origin = splitValues(style.transformOrigin).map(Number.parseFloat);
    const offset = (size, at) => (size > 0 && Number.isFinite(at) && Math.abs(size / 2 - at) >= 0.6 ? size / 2 - at : 0);
    const ox = offset(width, origin[0]);
    const oy = offset(height, origin[1]);
    const linear = { a: sx * m.a, b: sy * m.b, c: sx * m.c, d: sy * m.d };
    const turn = Number.parseFloat(siteValue(video, entry, style, "rotate")) || 0;
    return {
      width, height, sx, sy, linear, turn, isPlain: !isSet(style.transform), depth: [m.depthX ?? 0, m.depthY ?? 0],
      translate: siteValue(video, entry, style, "translate"),
      centerX: linear.a * ox + linear.c * oy + sx * m.x,
      centerY: linear.b * ox + linear.d * oy + sy * m.y,
      originX: ox, originY: oy,
    };
  }

  function rotateVector(angle, x, y) {
    const radian = angle * Math.PI / 180;
    const cos = Math.cos(radian);
    const sin = Math.sin(radian);
    return [cos * x - sin * y, sin * x + cos * y];
  }

  const lengthOf = (text, size) => [...(text ?? "").matchAll(/([+-]?)\s*([\d.]+)(%|px)/g)]
    .reduce((sum, [, sign, value, unit]) => sum + (sign === "-" ? -1 : 1) * Number(value) * (unit === "%" ? size / 100 : 1), 0);

  const flipsOf = ({ a, b, c, d }) => ({ flipX: a < 0 && Math.abs(b) < 0.01, flipY: d < 0 && Math.abs(c) < 0.01 });

  function layout(video, entry, parts) {
    if (entry.measured?.width && !video.offsetWidth && !video.offsetHeight) return entry.values;
    const site = entry.measured = readSite(video, entry);
    const { crop, rotate, fill } = parts;
    const base = bakedBase(video, entry, site);
    const linear = unbakeLinear(site.linear, base);
    const siteTurn = base === NOTHING_BAKED ? site.turn : absorbed.get(video).siteTurn;
    const angle = rotate?.angle ?? 0;
    const turned = angle % 180 !== 0;
    let scaleX = 1;
    let scaleY = 1;
    let focusX = 0;
    let focusY = 0;
    let clip = "";
    const view = crop?.({ width: site.width, height: site.height, ...flipsOf(linear) });
    if (view) {
      const box = rotate?.frame ?? site;
      const fit = turned ? Math.min(box.width / (view.height * view.scale), box.height / (view.width * view.scale)) : 1;
      scaleX = scaleY = view.scale * fit;
      focusX = linear.a * view.focusX + linear.c * view.focusY;
      focusY = linear.b * view.focusX + linear.d * view.focusY;
      clip = view.clip;
    } else {
      const stretch = fill && !video.matches?.(":fullscreen") ? fill : [1, 1];
      scaleX = Math.max((rotate?.scale ?? 1) * stretch[0], rotate?.frameScale ?? 0);
      scaleY = Math.max((rotate?.scale ?? 1) * stretch[1], rotate?.frameScale ?? 0);
    }
    const goal = angle || siteTurn;
    const [shiftX, shiftY] = rotateVector(goal, scaleX * focusX, scaleY * focusY).map((value) => -value);
    const [centerX, centerY] = rotateVector(site.turn, site.centerX, site.centerY);
    const [ownX, ownY] = splitValues(site.translate);
    entry.plan = {
      siteTurn, linear, depth: site.depth, width: site.width, height: site.height,
      centerX: centerX + lengthOf(ownX, site.width) - base.shiftX + base.driftX,
      centerY: centerY + lengthOf(ownY, site.height) - base.shiftY + base.driftY,
      applied: { angle: goal, scaleX, scaleY, shiftX, shiftY },
    };
    const isBaked = base !== NOTHING_BAKED;
    const turn = isBaked ? (goal - base.angle + 360) % 360 : angle;
    const ratios = [scaleX / base.scaleX, scaleY / base.scaleY];
    const [ratioX, ratioY] = base.angle % 180 ? ratios.reverse() : ratios;
    const [x, y] = rotateVector(turn || site.turn, ratioX * site.centerX, ratioY * site.centerY);
    const moveX = round(centerX - x + shiftX - base.shiftX + base.driftX);
    const moveY = round(centerY - y + shiftY - base.shiftY + base.driftY);
    const values = { rotate: turn ? `${turn}deg` : "", scale: "", translate: "", "clip-path": clip };
    if ((!isBaked && (view || turned)) || round(ratioX) !== 1 || round(ratioY) !== 1) {
      const first = round(ratioX * site.sx);
      const second = round(ratioY * site.sy);
      values.scale = first === second ? String(first) : `${first} ${second}`;
    }
    if ((!isBaked && view) || Math.abs(moveX) >= 0.01 || Math.abs(moveY) >= 0.01) {
      const own = splitValues(site.translate);
      const add = (base, move) => (base && base !== "0px" ? `calc(${base} + ${move}px)` : `${move}px`);
      values.translate = [add(own[0], moveX), add(own[1], moveY), ...own.slice(2)].join(" ");
    }
    return values;
  }

  function write(video, entry, values) {
    writeInline(video, values);
    rememberPast(video);
    entry.values = values;
    [entry.markText] = readInline(video, MARK);
  }

  function isKept(video, entry, values) {
    if (readInline(video, MARK)[0] !== entry.markText) return false;
    const mark = readMark(video);
    return PLACE_PROPS.every((prop) => !values[prop] || isOwn(video, mark, prop));
  }

  const isSame = (entry, values) => Object.keys(values).every((prop) => values[prop] === entry.values?.[prop]);

  function place(video, entry) {
    dropReturnedValues(video);
    noticeAbsorbed(video, entry);
    const parts = entry.suspended ? {} : entry.parts;
    const active = Object.keys(parts).length > 0 || absorbed.has(video);
    const values = active ? layout(video, entry, parts) : { rotate: "", scale: "", translate: "", "clip-path": "" };
    const changed = !isSame(entry, values);
    if (changed || !isKept(video, entry, values)) write(video, entry, values);
    savePlan(video, entry, values, changed);
    return changed;
  }

  function noticeState(video, entry) {
    const hovered = video.closest?.(":hover") ?? null;
    const state = pageState(video);
    if (readInline(video, MARK)[0] !== entry.markText || hovered !== entry.hovered || state !== entry.state || performance.now() - entry.probedAt >= PROBE_MS) entry.probe = true;
    entry.hovered = hovered;
    entry.state = state;
  }

  function wake() {
    activeUntil = performance.now() + ACTIVE_MS;
    clearTimeout(timer);
    timer = 0;
    schedule();
  }

  function schedule() {
    if (timer || frame || entries.size + detached.size === 0) return;
    isSettling = false;
    if (performance.now() < activeUntil && !document.hidden) frame = requestAnimationFrame(tick);
    else timer = setTimeout(tick, IDLE_MS);
  }

  function checkSettled() {
    if (frame || isSettling) return;
    clearTimeout(timer);
    isSettling = true;
    timer = setTimeout(tick, SETTLE_CHECK_MS);
  }

  const isNeeded = (video, entry) => entry.suspended || Object.keys(entry.parts).length > 0 || absorbed.has(video);

  function restoreUntracked(video) {
    restoreMarked(video);
    if (readBaked(video)) update(video, () => {});
  }

  function restoreDetached() {
    for (const reference of detached) {
      const video = reference.deref();
      if (video && !video.isConnected) continue;
      detached.delete(reference);
      if (video && !entries.has(video)) restoreUntracked(video);
    }
  }

  function restoreCopies() {
    if (performance.now() - copiesCheckedAt < IDLE_MS) return;
    copiesCheckedAt = performance.now();
    for (const video of document.querySelectorAll(MARKED)) if (!entries.has(video)) restoreUntracked(video);
  }

  function tick() {
    timer = 0;
    frame = 0;
    isSettling = false;
    if (!document.hidden) {
      restoreDetached();
      restoreCopies();
    }
    let isMoving = false;
    if (!document.hidden) {
      for (const [video, entry] of entries) {
        if (!video.isConnected && !entry.suspended && !Object.keys(entry.parts).length) {
          if (absorbed.has(video)) detached.add(new WeakRef(video));
          forget(video);
        }
        if (entry.suspended || !video.isConnected) continue;
        noticeState(video, entry);
        if (entry.probe) probeSite(video, entry);
        if (place(video, entry)) activeUntil = performance.now() + ACTIVE_MS;
        if (!isNeeded(video, entry)) forget(video);
        else if (absorbed.has(video) && performance.now() - entry.changedAt < SETTLE_MS) isMoving = true;
      }
    }
    if (isMoving && performance.now() >= activeUntil) checkSettled();
    else schedule();
  }

  const withoutMove = (transform) => transform.replace(/translate(?:3d)?\([^)]*\)/g, "");

  function skipPlainMove(video, entry) {
    const transform = video.style.getPropertyValue("transform");
    if (!transform || withoutMove(transform) !== withoutMove(entry.transform)) return false;
    if (Object.values(entry.values ?? {}).some(Boolean) || !SITE_PROPS.every((prop) => isNone(video, prop))) return false;
    entry.transform = transform;
    entry.changedAt = performance.now();
    return true;
  }

  function watchStyle(video) {
    if (typeof MutationObserver !== "function") return;
    if (!globalThis.chrome?.runtime?.id) {
      styleObserver?.disconnect();
      return;
    }
    styleObserver ??= new MutationObserver((records) => {
      if (!globalThis.chrome?.runtime?.id) {
        styleObserver.disconnect();
        return;
      }
      for (const { target } of records) {
        const entry = entries.get(target);
        if (!entry) {
          const isCleared = !target.style.getPropertyValue("transform");
          if (isCleared) dropBaked(target);
          if (isCleared || target.isConnected) restoreUntracked(target);
        } else if (absorbed.has(target) && !entry.suspended && target.style.getPropertyValue("transform") !== entry.transform) {
          if (!skipPlainMove(target, entry)) place(target, entry);
          if (isNeeded(target, entry)) checkSettled();
          else forget(target);
        }
      }
    });
    styleObserver.observe(video, { attributes: true, attributeFilter: ["style"] });
  }

  function forget(video) {
    entries.delete(video);
    watchStyle(video);
    resizeObserver?.unobserve(video);
    if (entries.size) return;
    resizeObserver?.disconnect();
    resizeObserver = null;
    clearTimeout(timer);
    cancelAnimationFrame(frame);
    timer = frame = 0;
    for (const type of WAKE_EVENTS) document.removeEventListener(type, wake, true);
  }

  function observeSize(video) {
    if (typeof ResizeObserver !== "function") return;
    resizeObserver ??= new ResizeObserver((records) => {
      for (const { target } of records) {
        const entry = entries.get(target);
        if (entry && !entry.suspended && place(target, entry)) wake();
      }
    });
    resizeObserver.observe(video);
  }

  function update(video, change) {
    let entry = entries.get(video);
    if (!entry) {
      restoreMarked(video);
      entry = { parts: {}, suspended: false, probe: movesByAnimation(video), probedAt: performance.now(), hovered: video.closest?.(":hover") ?? null, state: pageState(video), site: {}, values: null, measured: null, markText: "", transform: video.style.getPropertyValue("transform"), plan: null, planText: "", changedAt: performance.now() };
      if (entries.size === 0) for (const type of WAKE_EVENTS) document.addEventListener(type, wake, { capture: true, passive: true });
      entries.set(video, entry);
      observeSize(video);
    }
    change(entry);
    const changed = place(video, entry);
    if (!isNeeded(video, entry)) forget(video);
    else if (changed) wake();
    else schedule();
  }

  for (const video of document.querySelectorAll?.(MARKED) ?? []) restoreUntracked(video);

  globalThis.__cpaVideoPlace = Object.freeze({
    set(video, kind, part) {
      if (!part && !entries.get(video)?.parts[kind]) {
        if (!entries.has(video)) restoreUntracked(video);
        return;
      }
      update(video, ({ parts }) => {
        if (part) parts[kind] = part;
        else delete parts[kind];
      });
    },
    suspend(video, suspended) {
      if (!suspended && !entries.has(video)) return;
      update(video, (entry) => { entry.suspended = suspended; });
    },
    has: (video, kind) => Boolean(entries.get(video)?.parts[kind]),
    siteBox(video) {
      const { measured: site, plan } = entries.get(video) ?? {};
      if (!site || !plan) return null;
      const { width, height } = site;
      const { linear, centerX, centerY } = plan;
      const boxWidth = Math.abs(linear.a) * width + Math.abs(linear.c) * height;
      const boxHeight = Math.abs(linear.b) * width + Math.abs(linear.d) * height;
      return {
        left: (width - boxWidth) / 2 + centerX - site.originX,
        top: (height - boxHeight) / 2 + centerY - site.originY,
        width: boxWidth, height: boxHeight,
      };
    },
  });
})();
