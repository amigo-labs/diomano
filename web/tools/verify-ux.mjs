/**
 * The parts of the client that explain it, and the inputs that are not a mouse.
 *
 * `verify-input` holds the mouse and the keyboard to the control list. This
 * covers what surrounds them: the settings and moved keys, the build preview,
 * the signposts, the reasons a power gives, fingers, and a gamepad. The same
 * two rules apply: every wait is on observed state, and every check is on what
 * the simulation or the client did, not on a picture.
 *
 * Three pages, run side by side: a desktop, a phone, and a desktop with a
 * gamepad that the page is told about through a stand-in `getGamepads`.
 *
 * Usage:  node tools/verify-ux.mjs
 * Exits 0 when everything behaves, 1 otherwise.
 */

import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const DIST = join(resolve(fileURLToPath(new URL("..", import.meta.url))), "dist");
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".wasm": "application/wasm",
  ".webp": "image/webp",
  ".glb": "model/gltf-binary",
};

if (!existsSync(join(DIST, "index.html"))) {
  console.error("verify-ux: no build; run `just build-web` first");
  process.exit(1);
}

const server = createServer(async (req, res) => {
  const path = decodeURIComponent(new URL(req.url ?? "/", "http://localhost").pathname);
  const file = join(DIST, normalize(path === "/" ? "/index.html" : path));
  try {
    if (!file.startsWith(DIST + sep)) throw new Error("outside dist");
    const body = await readFile(file);
    res.writeHead(200, { "content-type": MIME[extname(file)] ?? "application/octet-stream" });
    res.end(body);
  } catch {
    res.writeHead(404).end("not found");
  }
});
await new Promise((ok) => server.listen(0, "127.0.0.1", () => ok()));
const url = `http://127.0.0.1:${server.address().port}/?seed=5eed&tier=1&ai=0`;

const executablePath = [
  process.env.DIOMANO_CHROMIUM ?? process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,
  "/opt/pw-browsers/chromium",
].find((p) => p && existsSync(p));
const browser = await chromium.launch({
  args: ["--enable-unsafe-swiftshader"],
  ...(executablePath ? { executablePath } : {}),
});

const results = [];

/** One page with the title card armed, and the helpers every part uses. */
async function open(part, contextOptions, init) {
  const context = await browser.newContext(contextOptions);
  const page = await context.newPage();
  page.setDefaultTimeout(90_000);
  page.on("console", (m) => {
    if (m.type() === "error")
      results.push({ part, name: "no console errors", ok: false, detail: m.text() });
  });
  page.on("pageerror", (e) =>
    results.push({ part, name: "no page errors", ok: false, detail: String(e) }),
  );
  if (init) await page.addInitScript(init);
  await page.goto(url, { waitUntil: "load" });
  await page.waitForFunction(() =>
    document.querySelector("#title-hint")?.textContent?.includes("beginnen"),
  );
  const read = (fn, arg) => page.evaluate(fn, arg);
  const becomes = async (fn, arg, timeout = 20_000) => {
    try {
      await page.waitForFunction(fn, arg, { timeout, polling: 50 });
      return true;
    } catch {
      return false;
    }
  };
  const tick = () => read(() => window.diomano.sim.e.dio_tick_count());
  const ticks = async (n) => {
    const from = await tick();
    await page.waitForFunction((t) => window.diomano.sim.e.dio_tick_count() >= t, from + n);
  };
  const check = (name, ok, detail = "") => results.push({ part, name, ok: Boolean(ok), detail });
  const hand = () => read(() => window.diomano.sim.e.dio_hand_amount(0));
  /** Put the lesson's own cell in view and say where it is on screen. */
  const markOnScreen = async () => {
    await page.waitForFunction(() => window.diomano.hud.mark() !== null);
    const at = await read(() => {
      const m = window.diomano.hud.mark();
      window.diomano.aimAtCell(m.face, m.x, m.y);
      return m;
    });
    await ticks(6);
    return { at, screen: await read((c) => window.diomano.cellScreen(c.face, c.x, c.y), at) };
  };
  return { page, read, becomes, tick, ticks, check, hand, markOnScreen };
}

async function desktop() {
  const { page, read, becomes, tick, ticks, check, hand, markOnScreen } = await open(
    "desktop",
    { viewport: { width: 800, height: 600 } },
    () => {
      window.audioContexts = [];
      window.AudioContext = class extends window.AudioContext {
        constructor() {
          super();
          window.audioContexts.push(this);
        }
      };
    },
  );

  // --- the title card and the settings ------------------------------------
  await page.click("#title-more summary");
  await page.click("#title-more summary");
  await page.click("#title-settings");
  await page.click("button[aria-label='Taste für Land aufschütten']");
  await page.keyboard.press("t");
  const label = await page.textContent("button[aria-label='Taste für Land aufschütten']");
  // Swapped, not doubled: brush takes what menu had.
  await page.click("button[aria-label='Taste für Kräfte']");
  await page.keyboard.press("b");
  const brush = await page.textContent("button[aria-label='Taste für Pinselgröße']");
  await page.locator("[data-flag=calm]").check();
  await page.keyboard.press("Escape");
  await page.waitForTimeout(300);
  check(
    "settings and the folded story do not start the match",
    (await tick()) === 0 && (await page.locator("#title:not(.overlay-hidden)").count()) === 1,
  );
  check(
    "a moved key is named, and the one it displaced swaps",
    label === "T" && brush === "Leertaste",
    `${label}, ${brush}`,
  );
  await page.click("#title-hint");
  await ticks(3);
  check("the start button starts the match", (await tick()) >= 3);
  // Pressed while the title card is still fading out (650 ms).
  await page.keyboard.press("p");
  const pausedInTheFade = (await page.locator("#title").count()) === 0;
  await page.waitForTimeout(900);
  check(
    "a pause right after the start keeps its card",
    pausedInTheFade && (await page.locator(".overlay.pause").count()) === 1,
  );
  await page.keyboard.press("p");

  // --- the first task, and what the preview promises -----------------------
  const { at, screen } = await markOnScreen();
  await page.mouse.move(screen.x, screen.y);
  check(
    "the lesson marks sea beside the player's own land",
    await read((c) => {
      const s = window.diomano.sim;
      return (
        s.height[s.idx(c.face, c.x, c.y)] <= s.e.dio_sea_level() &&
        s
          .settlements()
          .some((t) => t.owner === 0 && t.face === c.face && Math.hypot(t.x - c.x, t.y - c.y) < 13)
      );
    }, at),
  );
  const promised = await becomes(() => window.diomano.preview.forecast?.safe === true);
  check("the preview says the hand's earth is enough here", promised);
  const plan = await read(() => {
    const { forecast } = window.diomano.preview;
    return forecast && { cost: forecast.cost, level: forecast.level, cells: forecast.cells };
  });
  const before = await hand();
  await page.keyboard.down("r");
  await ticks(6);
  await page.keyboard.up("r");
  check("the old key no longer raises", (await hand()) === before);
  // Hold the new one until the brush stands where the preview drew it.
  await page.keyboard.down("t");
  const reached = await becomes(({ cells, level }) => {
    const s = window.diomano.sim;
    return cells.every((c) => s.height[s.idx(c.face, c.x, c.y)] >= level - 16);
  }, plan);
  await page.keyboard.up("t");
  await ticks(2);
  const spent = before - (await hand());
  check(
    "holding the moved key builds what the preview drew, for about its price",
    reached && spent > plan.cost * 0.5 && spent < plan.cost * 2,
    `promised ${plan.cost}, spent ${spent}`,
  );

  // --- a power that cannot be used says why ---------------------------------
  await page.keyboard.press("b");
  check("the moved menu key opens the powers", await becomes(() => window.diomano.radial.open));
  const last = page.locator(".radial-slice").last();
  const why = await last.locator(".why").textContent();
  const wave = await read(() => window.diomano.sim.e.dio_tide_strength());
  await page.keyboard.press("7");
  const said = await becomes(() =>
    /fehlen \d+ Mana/.test(document.querySelector(".hud-banner.shown")?.textContent ?? ""),
  );
  check(
    "a power out of reach says how much is missing, and does nothing",
    /^noch \d+/.test(why ?? "") &&
      said &&
      wave === (await read(() => window.diomano.sim.e.dio_tide_strength())),
    why ?? "",
  );
  await page.keyboard.press("1");
  check(
    "a digit casts",
    await becomes(
      () => window.diomano.sim.e.dio_magnet_active(0) === 1 && !window.diomano.radial.open,
    ),
  );

  // --- the hand does not hide its work -------------------------------------
  const opacity = () =>
    read(() => {
      let seen = 1;
      window.diomano.hand.group.traverse((o) => {
        if (
          o.material?.colorWrite &&
          o.material.type === "MeshLambertMaterial" &&
          o.material.transparent
        )
          seen = Math.min(seen, o.material.opacity);
      });
      return seen;
    });
  const far = await opacity();
  await read(() => window.diomano.camera.zoomBy(3));
  await becomes(() => window.diomano.camera.camera.position.length() < 1.4);
  await ticks(2);
  const near = await opacity();
  check(
    "the hand fades close in",
    far > 0.95 && near < 0.5,
    `${far.toFixed(2)} -> ${near.toFixed(2)}`,
  );

  // --- signposts ------------------------------------------------------------
  const post = page.locator(".post.theirs.shown");
  check("the opponent is signposted while out of sight", (await post.count()) === 1);
  await post.dispatchEvent("pointerdown");
  check(
    "the signpost leads there, to the middle of the screen",
    await becomes(() => {
      const g = window.diomano;
      const s = g.sim.settlements().find((t) => t.owner === 1);
      const p = g.cellScreen(s.face, s.x, s.y);
      return Math.abs(p.x - 400) < 200 && Math.abs(p.y - 300) < 200;
    }),
    JSON.stringify(
      await read(() => {
        const g = window.diomano;
        const s = g.sim.settlements().find((t) => t.owner === 1);
        return g.cellScreen(s.face, s.x, s.y);
      }),
    ),
  );

  // --- settings from the pause, and the lesson skipped for good -------------
  await page.keyboard.press("p");
  await page.click(".open-settings");
  await page.locator("[data-flag=contrast]").check();
  await page.keyboard.press("Escape");
  const stillPaused = (await page.locator(".overlay.pause").count()) === 1;
  await page.keyboard.press("p");
  check(
    "Escape closes the settings first, and the pause key ends the pause",
    stillPaused && (await becomes(() => document.querySelector(".overlay.pause") === null)),
  );
  check(
    "the clearer colours apply at once",
    await read(() => document.body.classList.contains("contrast")),
  );

  // --- sound after a phone call ---------------------------------------------
  // iOS takes the sound away with a state of its own, "interrupted".
  await read(() => {
    const ctx = window.audioContexts[0];
    Object.defineProperty(ctx, "state", { get: () => "interrupted" });
    ctx.resume = () => {
      window.resumed = true;
      return Promise.resolve();
    };
  });
  await page.keyboard.press("p");
  await page.keyboard.press("p");
  check("an interrupted sound comes back", await becomes(() => window.resumed === true));
  await page.locator(".hud-hint button").dispatchEvent("pointerdown");
  check(
    "a skipped lesson leaves and stays away",
    (await becomes(() => !document.querySelector(".hud-hint.shown"))) &&
      (await read(() => localStorage.getItem("diomano.lesson"))) === "1",
  );
}

async function phone() {
  const { page, read, becomes, ticks, check, hand, markOnScreen } = await open("phone", {
    viewport: { width: 390, height: 780 },
    hasTouch: true,
    isMobile: true,
  });
  await page.tap("#title-hint");
  await ticks(3);
  check("the touch buttons are up", await page.locator(".touch-raise").isVisible());
  await page.waitForFunction(() => document.querySelector(".hud-hint.shown"));
  check(
    "the lesson speaks of fingers",
    (await page.textContent(".hud-hint p"))?.includes("Aufschütten") ?? false,
  );
  const { at, screen } = await markOnScreen();
  const before = await hand();
  await page.touchscreen.tap(screen.x, screen.y);
  check(
    "a tap puts the hand down and raises nothing",
    (await becomes((c) => {
      const t = window.diomano.hand.target();
      return t && t.face === c.face && Math.hypot(t.x - c.x, t.y - c.y) <= 1.5;
    }, at)) && (await hand()) === before,
  );
  const cdp = await page.context().newCDPSession(page);
  const touch = (type, points) =>
    cdp.send("Input.dispatchTouchEvent", {
      type,
      touchPoints: points.map(([x, y], id) => ({ x, y, id })),
    });
  const box = await page.locator(".touch-raise").boundingBox();
  await touch("touchStart", [[box.x + box.width / 2, box.y + box.height / 2]]);
  await ticks(12);
  await touch("touchEnd", []);
  await ticks(2);
  const after = await hand();
  await ticks(6);
  check(
    "holding the button raises, letting go stops",
    after < before && (await hand()) === after,
    `${before} -> ${after}`,
  );

  const eye = () => read(() => window.diomano.camera.camera.position.toArray());
  const eyeBefore = await eye();
  await touch("touchStart", [[200, 400]]);
  for (let i = 1; i <= 5; i++) await touch("touchMove", [[200 + i * 20, 400]]);
  await touch("touchEnd", []);
  check(
    "one finger turns the planet",
    await becomes((b) => {
      const p = window.diomano.camera.camera.position.toArray();
      return Math.hypot(p[0] - b[0], p[1] - b[1], p[2] - b[2]) > 0.2;
    }, eyeBefore),
  );
  const far = Math.hypot(...(await eye()));
  await touch("touchStart", [
    [180, 400],
    [210, 400],
  ]);
  for (let i = 1; i <= 5; i++)
    await touch("touchMove", [
      [180 - i * 12, 400],
      [210 + i * 12, 400],
    ]);
  await touch("touchEnd", []);
  check(
    "two fingers apart come closer",
    await becomes((d) => window.diomano.camera.camera.position.length() < d - 0.2, far),
  );

  await page.tap(".touch-menu");
  await becomes(() => window.diomano.radial.open);
  const slices = await read(() =>
    [...document.querySelectorAll(".radial-slice")].map((e) => {
      const b = e.getBoundingClientRect();
      return b.left >= 0 && b.right <= innerWidth && b.top >= 0 && b.bottom <= innerHeight;
    }),
  );
  check(
    "every power is on a narrow screen",
    slices.length === 7 && slices.every(Boolean),
    slices.join(),
  );
  await page.locator(".radial-slice").first().tap();
  const armed = await read(
    () => window.diomano.radial.open && window.diomano.sim.e.dio_magnet_active(0) === 0,
  );
  await page.locator(".radial-slice").first().tap();
  check(
    "the first tap explains a power, the second casts it",
    armed && (await becomes(() => window.diomano.sim.e.dio_magnet_active(0) === 1)),
  );
}

async function gamepad() {
  const { page, read, becomes, tick, ticks, check, hand, markOnScreen } = await open(
    "gamepad",
    { viewport: { width: 800, height: 600 } },
    () => {
      window.pad = {
        connected: true,
        axes: [0, 0, 0, 0],
        buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })),
      };
      navigator.getGamepads = () => [window.pad];
      // The tour's two-second wait, held here: it would run out before a slow
      // renderer has drawn the frames the check needs.
      const { setTimeout, clearTimeout } = window;
      const TOUR = -1;
      window.setTimeout = (fn, ms, ...rest) => {
        if (ms !== 2000) return setTimeout(fn, ms, ...rest);
        window.tour = true;
        return TOUR;
      };
      window.clearTimeout = (id) => {
        if (id === TOUR) window.tour = false;
        else clearTimeout(id);
      };
    },
  );
  const set = (i, on) =>
    read(
      ([i, on]) => {
        window.pad.buttons[i] = { pressed: on, value: on ? 1 : 0 };
      },
      [i, on],
    );
  /** Down and up, each seen by at least two polls. */
  const frames = () =>
    read(
      () =>
        new Promise((ok) =>
          requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(ok))),
        ),
    );
  const press = async (i) => {
    await set(i, true);
    await frames();
    await set(i, false);
    await frames();
  };
  const axes = (a) =>
    read((a) => {
      window.pad.axes = a;
    }, a);
  await read(() => dispatchEvent(new Event("gamepadconnected")));
  await frames();
  await press(0);
  check("A starts the match", await becomes(() => window.diomano.sim.e.dio_tick_count() > 3));
  // The opening tour waits two seconds over the opponent and then pans home.
  const waiting = await read(() => window.tour);
  await axes([1, 0, 0, 0]);
  check(
    "the stick calls off the opening tour",
    waiting && (await becomes(() => window.tour === false)),
  );
  await axes([0, 0, 0, 0]);
  await becomes(() => document.querySelector("#title") === null);

  const { at } = await markOnScreen();
  await page.waitForFunction(() => document.querySelector(".hud-hint.shown"));
  check(
    "the lesson speaks of triggers",
    (await page.textContent(".hud-hint p"))?.includes("RT") ?? false,
  );
  const before = await hand();
  await read((c) => window.diomano.aimAtCell(c.face, c.x, c.y), at);
  await set(7, true);
  await ticks(10);
  await set(7, false);
  await frames();
  await ticks(2);
  const after = await hand();
  await ticks(6);
  check(
    "RT raises, letting go stops",
    after < before && (await hand()) === after,
    `${before} -> ${after}`,
  );

  const from = await read(() => window.diomano.camera.camera.position.toArray());
  await axes([1, 0, 0, 0]);
  await ticks(10);
  await axes([0, 0, 0, 0]);
  check(
    "the stick turns the planet",
    await read((b) => {
      const p = window.diomano.camera.camera.position.toArray();
      return Math.hypot(p[0] - b[0], p[1] - b[1], p[2] - b[2]) > 0.05;
    }, from),
  );

  await press(0);
  const opened = await becomes(() => window.diomano.radial.open);
  await axes([0, -1, 0, 0]);
  await becomes(() => document.querySelector(".radial-slice.lit") !== null);
  await axes([0, 0, 0, 0]);
  await press(0);
  check(
    "A opens the powers, the stick picks and A casts",
    opened &&
      (await becomes(
        () => window.diomano.sim.e.dio_magnet_active(0) === 1 && !window.diomano.radial.open,
      )),
  );

  await press(9);
  const paused = await becomes(() => document.querySelector(".overlay.pause") !== null);
  const stoppedAt = await tick();
  await press(9);
  check(
    "Start pauses and resumes",
    paused && (await becomes((t) => window.diomano.sim.e.dio_tick_count() > t, stoppedAt)),
  );
}

let crashed = null;
try {
  const done = await Promise.allSettled([desktop(), phone(), gamepad()]);
  crashed = done
    .filter((d) => d.status === "rejected")
    .map((d) => String(d.reason?.stack ?? d.reason));
} finally {
  await browser.close();
  server.close();
}
for (const r of results) {
  console.log(
    `  ${r.ok ? "ok  " : "FAIL"}  ${r.part}: ${r.name}${r.detail ? ` — ${r.detail}` : ""}`,
  );
}
for (const c of crashed) console.error(`verify-ux: ${c}`);
const failed = results.filter((r) => !r.ok).length;
if (failed > 0 || crashed.length > 0) {
  console.error(`verify-ux: ${failed} of ${results.length} checks failed`);
  process.exit(1);
}
console.log(`verify-ux: OK — ${results.length} checks.`);
