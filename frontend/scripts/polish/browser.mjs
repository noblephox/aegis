/**
 * The eyes of the polish loop (scripts/polish.mjs) and of scripts/look.mjs:
 * opens pages in one look, takes pictures, runs probes, and compares two sets
 * of pictures. Uses the repo's Playwright; needs a running app.
 */
import { availableParallelism, loadavg } from "node:os"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"

/** Every look a page can be seen in. Cookies are read by the server. */
export const VIEWS = {
  "1440-light": { width: 1440, height: 900, mode: "light" },
  "1440-dark": { width: 1440, height: 900, mode: "dark" },
  "1024-light": { width: 1024, height: 768, mode: "light" },
  "820-dark": { width: 820, height: 1180, mode: "dark" },
  "1080-touch": { width: 1080, height: 810, mode: "light", touch: true },
  "390-light": { width: 390, height: 844, mode: "light", touch: true },
  "390-dark": { width: 390, height: 844, mode: "dark", touch: true },
  "1440-light-crisp": { width: 1440, height: 900, mode: "light", contrast: "crisp" },
  "1440-dark-crisp": { width: 1440, height: 900, mode: "dark", contrast: "crisp" },
  "1440-light-soft": { width: 1440, height: 900, mode: "light", contrast: "soft" },
  "1440-dark-soft": { width: 1440, height: 900, mode: "dark", contrast: "soft" },
  "1440-light-tinted": { width: 1440, height: 900, mode: "light", gray: "dusk", theme: "periwinkle" },
  "1440-dark-tinted": { width: 1440, height: 900, mode: "dark", gray: "dusk", theme: "periwinkle" },
}

/** Pages open at once. */
// Several lanes may share the machine: take what is free, up to half of it.
export const WORKERS = Math.min(Math.floor(availableParallelism() / 2), Math.max(3, Math.floor(availableParallelism() - loadavg()[0])))

export const slug = (route) =>
  route === "/" ? "home" : route.slice(1).replace(/[^\w.-]+/g, "__")

/**
 * Grey text edges only: Chromium picks coloured ones by layer, which differs from run to run.
 * No hinting: on Linux it rounds every letter to whole pixels, so text is cut that nobody else sees cut.
 */
const CHROMIUM = ["--disable-lcd-text", "--font-render-hinting=none"]

export async function withBrowser(work) {
  const { chromium } = await import("@playwright/test")
  const browser = await chromium.launch({ args: CHROMIUM })
  try {
    return await work(browser)
  } finally {
    await browser.close()
  }
}

async function settle(page) {
  await page.evaluate(async () => {
    await document.fonts.ready
    for (let i = 0; i < 6; i++) await new Promise(requestAnimationFrame)
  })
}

/** A page of the app in one view, in its own context. */
/** Until nothing has changed for a while: late chunks, charts, first data. Live pages never rest, so not for long. */
async function quiet(page) {
  await page.evaluate(
    () =>
      new Promise((done) => {
        let timer = setTimeout(done, 600)
        new MutationObserver(() => {
          clearTimeout(timer)
          timer = setTimeout(done, 600)
        }).observe(document, { subtree: true, childList: true, attributes: true, characterData: true })
        setTimeout(done, 5000)
      })
  )
}
export async function open(browser, base, route, viewId, { motion = false, headers } = {}) {
  const view = VIEWS[viewId]
  if (!view) throw new Error(`Unknown view "${viewId}". One of: ${Object.keys(VIEWS).join(", ")}`)
  const context = await browser.newContext({
    viewport: { width: view.width, height: view.height },
    hasTouch: Boolean(view.touch),
    isMobile: Boolean(view.touch),
    colorScheme: view.mode,
    reducedMotion: motion ? "no-preference" : "reduce",
    extraHTTPHeaders: headers,
  })
  const cookies = { ashy_mode: view.mode, ashy_contrast: view.contrast, ashy_gray: view.gray, ashy_theme: view.theme }
  await context.addCookies(
    Object.entries(cookies)
      .filter(([, value]) => value)
      .map(([name, value]) => ({ name, value, url: base }))
  )
  const page = await context.newPage()
  // The same "random" figures every time.
  await page.addInitScript(() => {
    let seed = 7
    Math.random = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  })
  const response = await page.goto(new URL(route, base).href, { waitUntil: "load", timeout: 90_000 })
  if (!response || response.status() >= 500)
    throw new Error(`${route} answered ${response?.status() ?? "nothing"}`)
  await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => {})
  // The dev server's own badge is not the app.
  await page.addStyleTag({ content: "nextjs-portal{display:none!important}" })
  await quiet(page)
  await settle(page)
  return { page, close: () => context.close() }
}

const STEPS = {
  hover: (page, selector) => page.locator(selector).first().hover(),
  click: (page, selector) => page.locator(selector).first().click(),
  rightclick: (page, selector) => page.locator(selector).first().click({ button: "right" }),
  focus: (page, selector) => page.locator(selector).first().focus(),
  fill: (page, selector, text) => page.locator(selector).first().fill(text),
  press: (page, key) => page.keyboard.press(key),
  scroll: (page, selector) => page.locator(selector).first().scrollIntoViewIfNeeded(),
  wait: (page, ms) => page.waitForTimeout(Math.min(Number(ms) || 0, 5000)),
}

export async function runSteps(page, steps = []) {
  for (const [name, ...args] of steps) {
    if (!STEPS[name]) throw new Error(`Unknown step "${name}". One of: ${Object.keys(STEPS).join(", ")}`)
    await STEPS[name](page, ...args)
  }
  if (steps.length) {
    await page.waitForTimeout(350)
    await settle(page)
  }
}

/** Runs a probe and returns the measured value. */
export async function measure(browser, base, probe) {
  // Some faults show in one engine only: "engine": "firefox" or "webkit".
  const own =
    probe.engine &&
    (await (await import("@playwright/test"))[probe.engine].launch(probe.engine === "chromium" ? { args: CHROMIUM } : {}))
  const { page, close } = await open(own || browser, base, probe.route, probe.view, { motion: probe.motion })
  try {
    await runSteps(page, probe.steps)
    return await page.evaluate(probe.measure)
  } finally {
    await close()
    if (own) await own.close()
  }
}

/** Grows the viewport until the shell's inner scroller is whole: a page may still grow once more of it is on screen. */
export async function whole(page, view) {
  const { width, height } = VIEWS[view]
  for (let now = height, round = 0; round < 4; round++) {
    const hidden = await page.evaluate(() => {
      const main = document.querySelector("#main")
      return main ? main.scrollHeight - main.clientHeight : 0
    })
    if (hidden <= 0 || now >= 8000) break
    now = Math.min(now + hidden, 8000)
    await page.setViewportSize({ width, height: now })
    await quiet(page)
    await settle(page)
  }
}

/** One picture. */
export async function snap(browser, base, { route, view, steps, file, full = true }) {
  const { page, close } = await open(browser, base, route, view)
  try {
    if (full) await whole(page, view)
    // Code editors load late, and line their numbers up once on screen.
    if (full)
      await page
        .waitForFunction(
          () => !document.querySelector('[data-slot="code-editor-sizer"], [data-cm-unmeasured]'),
          null,
          { timeout: 5000 }
        )
        .catch(() => {})
    await runSteps(page, steps)
    // "2m ago" becomes "11m ago" between two runs and moves what is beside it.
    // The page's own timers stop first, or a tick would undo it.
    const still = () => {
      const last = Number(setTimeout(() => {}, 0))
      for (let id = 1; id <= last; id++) clearTimeout(id)
      for (const time of document.querySelectorAll("time")) time.textContent = "12:00"
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
      for (let node = walker.nextNode(); node; node = walker.nextNode())
        if (/\d+\s?\w+ ago|just now/.test(node.data))
          node.data = node.data.replace(/\d+\s?\w+ ago|just now/g, "1m ago")
    }
    // Twice: a page that hydrates late writes its own words back once.
    await page.evaluate(still)
    await page.waitForTimeout(150)
    await page.evaluate(still)
    mkdirSync(dirname(file), { recursive: true })
    await page.screenshot({
      path: file,
      animations: "disabled",
      // Clocks and live data move between two runs; they are not the look.
      mask: [page.locator('time, [data-slot="freshness"], [data-visual-skip]')],
      maskColor: "#888888",
    })
    return file
  } finally {
    await close()
  }
}

/** Runs jobs a few at a time; a failed job is retried once, then reported. */
async function pool(jobs, run) {
  const failed = []
  let at = 0
  await Promise.all(
    Array.from({ length: Math.min(WORKERS, jobs.length) }, async () => {
      while (at < jobs.length) {
        const job = jobs[at++]
        try {
          await run(job).catch(() => run(job))
        } catch (error) {
          failed.push(`${job.name}: ${String(error.message).split("\n")[0]}`)
        }
      }
    })
  )
  return failed
}

export async function shootAll(browser, base, routes, views, dir) {
  const jobs = routes.flatMap((route) =>
    views.map((view) => ({ route, view, name: `${slug(route)}@${view}` }))
  )
  const failed = await pool(jobs, (job) =>
    snap(browser, base, { ...job, file: join(dir, `${job.name}.png`) })
  )
  return { names: jobs.map((job) => job.name), failed }
}

/**
 * Compares pictures by pixel in the browser (no image library). Returns the
 * number of clearly different pixels per name; a different size is all of them.
 */
export async function compare(browser, names, dirA, dirB, diffDir) {
  const context = await browser.newContext()
  const result = {}
  const pages = await Promise.all(Array.from({ length: WORKERS }, () => context.newPage()))
  let at = 0
  await Promise.all(
    pages.map(async (page) => {
      while (at < names.length) {
        const name = names[at++]
        const files = [join(dirA, `${name}.png`), join(dirB, `${name}.png`)]
        if (!files.every(existsSync)) {
          result[name] = Infinity
          continue
        }
        const [a, b] = files.map((file) => readFileSync(file))
        if (a.equals(b)) {
          result[name] = 0
          continue
        }
        const out = await page.evaluate(
          async ([a, b]) => {
            const load = async (data) =>
              createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob())
            const images = await Promise.all([load(a), load(b)])
            const width = Math.max(...images.map((i) => i.width))
            const height = Math.max(...images.map((i) => i.height))
            const [x, y] = images.map((image) => {
              const ctx = new OffscreenCanvas(width, height).getContext("2d", { willReadFrequently: true })
              ctx.drawImage(image, 0, 0)
              return ctx.getImageData(0, 0, width, height)
            })
            let changed = 0
            for (let i = 0; i < x.data.length; i += 4) {
              const d = Math.max(
                Math.abs(x.data[i] - y.data[i]),
                Math.abs(x.data[i + 1] - y.data[i + 1]),
                Math.abs(x.data[i + 2] - y.data[i + 2]),
                Math.abs(x.data[i + 3] - y.data[i + 3])
              )
              // 2 of 255 is encoder and antialiasing noise.
              if (d > 2) {
                changed++
                y.data.set([255, 0, 80, 255], i)
              } else {
                for (let c = 0; c < 3; c++) y.data[i + c] = 200 + y.data[i + c] / 5
              }
            }
            const canvas = new OffscreenCanvas(width, height)
            canvas.getContext("2d").putImageData(y, 0, 0)
            const bytes = new Uint8Array(await (await canvas.convertToBlob()).arrayBuffer())
            let text = ""
            for (let i = 0; i < bytes.length; i += 32768)
              text += String.fromCharCode(...bytes.subarray(i, i + 32768))
            return { changed, image: btoa(text) }
          },
          [a.toString("base64"), b.toString("base64")]
        )
        result[name] = out.changed
        if (diffDir && out.changed) {
          mkdirSync(diffDir, { recursive: true })
          writeFileSync(join(diffDir, `${name}.png`), Buffer.from(out.image, "base64"))
        }
      }
    })
  )
  await context.close()
  return result
}
