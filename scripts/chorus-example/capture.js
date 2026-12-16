// capture.js takes the goa.design Chorus page's dashboard screenshots from
// the isolated test server (127.0.0.1:9450) seeded by seed.py.
// For each theme (light, dark) and size (desktop 1440x960, mobile 390x700) it
// opens the real Chorus dashboard in headless Chrome, opens the
// side-by-side Plan split pane on desktop so the pinned plan is visible next to
// the swimlane map and message stream, saves a PNG, and records where each
// discussion-map dot sits as a percentage of the image so the page can place
// numbered markers on the exact message they refer to. It never sends a message.
// Run: PW=<path to playwright module> node capture.js
const fs = require("fs");
const path = require("path");
const { chromium } = require(process.env.PW || "playwright");

const ADDR = process.env.CHORUS_ADDR || "127.0.0.1:9450";
const URL = `http://${ADDR}/#swarm=auth&target=%23auth`;
const OUT = __dirname;
const SIZES = { desktop: [1440, 960], mobile: [390, 700] };

// shoot opens one theme and size, saves the screenshot, and returns the dot
// positions of visible dots keyed by message sequence number.
async function shoot(browser, theme, size) {
  const [width, height] = SIZES[size];
  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: 1,
    colorScheme: theme,
  });
  await context.addInitScript((t) => {
    try {
      const seenAt = String(Date.now() + 60000);
      localStorage.setItem("chorus_theme", t);
      localStorage.setItem("chorus_map_collapsed", "0");
      localStorage.setItem("chorus_handle", "dana");
      localStorage.setItem("chorus_handle:auth", "dana");
      localStorage.setItem("chorus_seen:auth:dana", seenAt);
    } catch {}
  }, theme);
  const page = await context.newPage();
  await page.goto(URL);
  await page.waitForSelector("#discussion-map [data-focus-key='map-dot:#auth:11'] .map-dot-core", { timeout: 15000 });
  await page.waitForSelector(".message-row[data-message-key='#auth:11']", { timeout: 15000 });

  if (size === "desktop") {
    const planBtn = page.locator("#btn-toggle-plan");
    if (await planBtn.isVisible()) {
      await planBtn.click();
      await page.waitForSelector("#plan-pane:not([hidden])", { timeout: 5000 });
      await page.evaluate(() => Promise.allSettled(document.getAnimations().map((a) => a.finished)));
    }
  } else {
    // Ensure early turns (#auth#1, #2, #6, #7) sit cleanly in view on 390px mobile.
    await page.evaluate(() => {
      const scroller = document.querySelector("#discussion-map .map-scroller");
      if (scroller) scroller.scrollLeft = 0;
    });
  }

  await page.evaluate(() => {
    (document.activeElement)?.blur?.();
  });
  await page.mouse.move(width - 2, height - 2);
  await page.waitForTimeout(500);

  const name = `dashboard-${size}-${theme}`;
  await page.screenshot({ path: path.join(OUT, `${name}.png`) });

  const dots = await page.evaluate(([w, h]) => {
    const out = {};
    const scroller = document.querySelector("#discussion-map .map-scroller");
    const clip = scroller.getBoundingClientRect();
    for (const g of scroller.querySelectorAll("[data-focus-key^='map-dot:#auth:']")) {
      const seq = g.dataset.focusKey.split(":").pop();
      const core = g.querySelector(".map-dot-core");
      const bounds = core.getBoundingClientRect();
      const x = bounds.left + bounds.width / 2;
      const y = bounds.top + bounds.height / 2;
      if (!bounds.width || !bounds.height ||
          x < Math.max(0, clip.left) || x >= Math.min(w, clip.right) ||
          y < Math.max(0, clip.top) || y >= Math.min(h, clip.bottom)) continue;
      out[seq] = {
        x: +((x / w) * 100).toFixed(2),
        y: +((y / h) * 100).toFixed(2),
      };
    }
    return out;
  }, [width, height]);

  await context.close();
  return { name, dots };
}

(async () => {
  const browser = await chromium.launch({ channel: "chrome" }).catch(() => chromium.launch());
  const result = {};
  try {
    for (const theme of ["light", "dark"]) {
      for (const size of Object.keys(SIZES)) {
        const { name, dots } = await shoot(browser, theme, size);
        result[name] = dots;
        console.log(name, Object.keys(dots).length, "dots");
      }
    }
  } finally {
    await browser.close();
  }
  fs.writeFileSync(path.join(OUT, "dots.json"), JSON.stringify(result, null, 2));
})();
