#!/usr/bin/env node
/**
 * Pictures of your screens, each beside a screen the owner approved, and the
 * few faults a script can see (.agents/skills/ashy-align/SKILL.md).
 *
 *   node scripts/look.mjs /users /users/bob --beside /demo/items,/demo/items/item-001
 *
 *   --url      where the app runs (LOOK_URL, default http://127.0.0.1:3000)
 *   --beside   one approved screen per route, or one for all; a path is taken
 *              from the public Ashy demo, a full address as it is
 *   --views    default 1440-light,1440-dark,820-dark,390-light
 *   --steps    '[["fill","input[type=password]","..."],["press","Enter"]]', done
 *              on every page of yours before the picture (sign in, open, hover)
 *   --header   "X-Forwarded-User: alice", more than once if needed
 *   --out      default .look (keep it out of git)
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { parseArgs } from "node:util"

import { open, runSteps, slug, VIEWS, whole, withBrowser } from "./polish/browser.mjs"

export const DEMO = "https://noblephox.github.io/ashy"
const DEFAULT_VIEWS = "1440-light,1440-dark,820-dark,390-light"

/**
 * One reference per route: as many as routes, one for all, or none.
 * @param {string[]} routes
 * @param {string | undefined} beside
 * @returns {{ route: string, beside: string | null }[]}
 */
export function pairs(routes, beside) {
  const list = beside ? beside.split(",").map((one) => one.trim()).filter(Boolean) : []
  if (list.length > 1 && list.length !== routes.length)
    throw new Error(`--beside names ${list.length} screens for ${routes.length} routes: give one for all, or one each`)
  return routes.map((route, i) => {
    const one = list.length > 1 ? list[i] : list[0]
    if (!one) return { route, beside: null }
    return { route, beside: /^https?:/.test(one) ? one : DEMO + (one.startsWith("/") ? one : `/${one}`) }
  })
}

/* Runs in the page. Only what is wrong on any screen; the rest needs eyes. */
function faults() {
  const out = []
  const box = (el) => el.getBoundingClientRect()
  // Text for screen readers only stands in a box of 1px.
  const seen = (el) => box(el).width > 2 && box(el).height > 2 && getComputedStyle(el).visibility !== "hidden"
  const name = (el) => (el.getAttribute("aria-label") || el.textContent || "").trim().replace(/\s+/g, " ").slice(0, 40)
  const main = document.querySelector("#main") || document.body

  for (const el of [document.documentElement, main])
    if (el.scrollWidth - el.clientWidth > 1) {
      out.push(`the page is ${el.scrollWidth - el.clientWidth}px wider than the screen`)
      break
    }

  const CARD = '[data-slot="card"], .surface'
  const parents = new Set([...main.querySelectorAll(CARD)].flatMap((card) => {
    const up = []
    for (let el = card.parentElement; el && main.contains(el); el = el.parentElement) up.push(el)
    return up
  }))
  for (const parent of parents) {
    if (parent.closest(CARD)) continue
    const columns = [...parent.children].filter((el) => seen(el) && (el.matches(CARD) || el.querySelector(CARD)))
    const rows = Map.groupBy(columns, (el) => Math.round(box(el).top))
    for (const row of rows.values()) {
      if (row.length < 2) continue
      const feet = row.map((el) => Math.max(...[el, ...el.querySelectorAll(CARD)].filter((c) => c.matches(CARD)).map((c) => box(c).bottom)))
      const gap = Math.round(Math.max(...feet) - Math.min(...feet))
      if (gap > 1) out.push(`cards side by side end ${gap}px apart: ${row.map((el) => `"${name(el)}"`).join(", ")}`)
    }
  }

  const button = 'button, a[data-slot="button"]'
  const bars = new Set([...main.querySelectorAll(button)].map((el) => el.parentElement))
  for (const bar of bars) {
    // A cross that lies on its field is part of it, not its neighbour.
    const row = [...bar.children].filter((el) => el.matches(button) && seen(el) && getComputedStyle(el).position !== "absolute")
    if (row.length < 2 || row.some((el) => Math.abs(box(el).top + box(el).height / 2 - box(row[0]).top - box(row[0]).height / 2) > 8)) continue
    const heights = [...new Set(row.map((el) => Math.round(box(el).height)))]
    if (heights.length > 1) out.push(`buttons in one row are ${heights.join(" and ")}px high: ${row.map((el) => `"${name(el)}"`).join(", ")}`)
  }

  const cut = [...main.querySelectorAll("*")].filter(
    (el) => !el.children.length && el.scrollWidth - el.clientWidth > 1 && seen(el) && getComputedStyle(el).overflowX !== "visible" && !el.matches("input, textarea")
  )
  if (cut.length) out.push(`cut text (fine only where there is no room): ${cut.slice(0, 5).map((el) => `"${name(el)}"`).join(", ")}${cut.length > 5 ? ` and ${cut.length - 5} more` : ""}`)
  return [...new Set(out)]
}

async function picture(browser, address, view, file, { headers, steps, check } = {}) {
  const at = new URL(address)
  const { page, close } = await open(browser, at.origin, at.pathname + at.search, view, { headers })
  const problems = []
  page.on("pageerror", (error) => problems.push(`error in the page: ${error.message.split("\n")[0]}`))
  try {
    await runSteps(page, steps)
    await whole(page, view)
    if (check) problems.push(...(await page.evaluate(faults)))
    writeFileSync(file, await page.screenshot({ animations: "disabled" }))
    return problems
  } finally {
    await close()
  }
}

/** Yours on the left, the approved one on the right, at one scale. */
async function sheet(browser, files, labels, view, out) {
  const { width } = VIEWS[view]
  const page = await browser.newPage({ viewport: { width: width * files.length + 24, height: 600 } })
  const src = (file) => `data:image/png;base64,${readFileSync(file).toString("base64")}`
  await page.setContent(
    `<body style="margin:0;display:flex;gap:24px;align-items:start;background:#c0c;font:600 20px system-ui;color:#fff">` +
      files.map((file, i) => `<div style="width:${width}px"><p style="margin:6px 12px">${labels[i]}</p><img style="width:100%;display:block" src="${src(file)}"></div>`).join("")
  )
  await page.screenshot({ path: out, fullPage: true })
  await page.close()
}

async function main() {
  const { values, positionals: routes } = parseArgs({
    allowPositionals: true,
    options: {
      url: { type: "string", default: process.env.LOOK_URL || "http://127.0.0.1:3000" },
      beside: { type: "string" },
      views: { type: "string", default: DEFAULT_VIEWS },
      steps: { type: "string" },
      header: { type: "string", multiple: true, default: [] },
      out: { type: "string", default: ".look" },
      help: { type: "boolean", short: "h" },
    },
  })
  if (values.help || !routes.length) {
    console.log(readFileSync(new URL(import.meta.url), "utf8").match(/\/\*\*[\s\S]*?\*\//)[0].replace(/^(\/\*\*| \*\/| \* ?)/gm, "").trim())
    process.exit(values.help ? 0 : 1)
  }
  const views = values.views.split(",").map((view) => view.trim())
  for (const view of views) if (!VIEWS[view]) throw new Error(`Unknown view "${view}". One of: ${Object.keys(VIEWS).join(", ")}`)
  const headers = Object.fromEntries(values.header.map((line) => [line.slice(0, line.indexOf(":")).trim(), line.slice(line.indexOf(":") + 1).trim()]))
  const steps = values.steps ? JSON.parse(values.steps) : []
  mkdirSync(values.out, { recursive: true })

  await withBrowser(async (browser) => {
    for (const { route, beside } of pairs(routes, values.beside)) {
      const name = slug(route.replace(/^https?:\/\//, "/"))
      await Promise.all(
        views.map(async (view) => {
          const file = join(values.out, `${name}@${view}.png`)
          const mine = join(values.out, `.mine-${name}@${view}.png`)
          const theirs = join(values.out, `.beside-${name}@${view}.png`)
          const problems = await picture(browser, new URL(route, values.url).href, view, mine, { headers, steps, check: true })
          let pair = null
          if (beside)
            pair = await picture(browser, beside, view, theirs).then(() => theirs, (error) => {
              problems.push(`no picture of ${beside}: ${error.message.split("\n")[0]}`)
              return null
            })
          await sheet(browser, pair ? [mine, pair] : [mine], [`yours: ${route}`, `approved: ${beside}`], view, file)
          for (const one of [mine, theirs]) rmSync(one, { force: true })
          console.log([file, ...problems.map((text) => `  - ${text}`)].join("\n"))
        })
      )
    }
  })
  console.log("\nNow open every picture. The list above is only what a script can see.")
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main().catch((error) => {
    console.error(error.message)
    process.exit(1)
  })
