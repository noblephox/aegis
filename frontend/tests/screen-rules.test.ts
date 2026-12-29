import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { ESLint } from "eslint";
import { beforeAll, describe, expect, it } from "vitest";

import { DEFAULT_PAGE_SIZE_OPTIONS } from "@/lib/page-size-prefs";

/**
 * Kit-owned, demo-free screen guardrails (keep in downstream Ashy projects).
 *
 * Scans `app/**\/*.tsx` (excluding template docs, studio, API routes, and mock
 * backend) so every downstream panel automatically enforces Ashy's structural
 * table, filter, and breadcrumb invariants without hardcoded demo paths.
 */

const IGNORED_PREFIXES = [
  "app/(docs)/",
  "app/studio/",
  "app/api/",
  "app/mock-backend/",
];

function toPosix(p: string): string {
  return p.replaceAll("\\", "/");
}

function collectAppTsx(dir = "app"): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    const rel = toPosix(relative(process.cwd(), full));
    if (IGNORED_PREFIXES.some((prefix) => rel.startsWith(prefix))) return [];
    if (statSync(full).isDirectory()) return collectAppTsx(full);
    return rel.endsWith(".tsx") ? [rel] : [];
  });
}

function resolveScreenSource(filePath: string): string {
  const source = readFileSync(filePath, "utf8");
  const chunks = [source];
  for (const match of source.matchAll(/from\s+["']@\/(app\/[^"']+)["']/g)) {
    const base = match[1];
    for (const candidate of [
      `${base}.tsx`,
      `${base}.ts`,
      `${base}/index.tsx`,
    ]) {
      if (existsSync(candidate)) {
        chunks.push(readFileSync(candidate, "utf8"));
        break;
      }
    }
  }
  return chunks.join("\n");
}

describe("Ashy screen architecture guardrails", () => {
  const screenFiles = collectAppTsx();
  const tableFiles = screenFiles.filter((file) =>
    /<(ListTable|DataTable)\b/.test(readFileSync(file, "utf8")),
  );

  it("no table combines rowHref (detail page) with RowMenu", () => {
    const mixed = tableFiles.filter((file) => {
      const source = readFileSync(file, "utf8");
      return /<RowMenu\b/.test(source) && /\browHref=/.test(source);
    });
    expect(
      mixed,
      "Detail-page lists use rowHref without RowMenu; small inline-action lists use RowMenu without rowHref.",
    ).toEqual([]);
  });

  it("every table with RowMenu wires bulkActions, rowMenuOpeners, and cellKind: 'menu'", () => {
    const menuTables = tableFiles.filter((file) =>
      /<RowMenu\b/.test(readFileSync(file, "utf8")),
    );
    const violations = menuTables.flatMap((file) => {
      const source = readFileSync(file, "utf8");
      const issues: string[] = [];
      if (!/\bbulkActions=/.test(source)) {
        issues.push(`${file}: missing bulkActions alongside RowMenu`);
      }
      if (!/rowEvents=\{[\s\S]{0,120}rowMenuOpeners\(/.test(source)) {
        issues.push(`${file}: missing rowEvents={rowMenuOpeners(...)}`);
      }
      if (!/cellKind:\s*["']menu["']/.test(source)) {
        issues.push(`${file}: RowMenu column missing meta.cellKind: "menu"`);
      }
      return issues;
    });
    expect(violations).toEqual([]);
  });

  it("every screen DataTable persists view state via urlState", () => {
    const missingUrlState = screenFiles
      .filter((file) => /<DataTable\b/.test(readFileSync(file, "utf8")))
      .filter((file) => !/\burlState\b/.test(readFileSync(file, "utf8")));
    expect(
      missingUrlState,
      "Pass urlState on screen DataTables so search, filters, sort, and page survive reload.",
    ).toEqual([]);
  });

  it("every filtered table handles the NoMatches state", () => {
    const missingNoMatches = tableFiles
      .filter((file) => /\bfilters=/.test(readFileSync(file, "utf8")))
      .filter((file) => !/<NoMatches\b/.test(readFileSync(file, "utf8")));
    expect(
      missingNoMatches,
      "Filtered tables must render <NoMatches /> when filters yield 0 rows (distinct from EmptyState).",
    ).toEqual([]);
  });

  it("every dynamic [param] route renders <SetCrumb> for readable breadcrumbs", () => {
    const dynamicPages = screenFiles.filter(
      (file) =>
        /\/\[[^.\]]+\]\/(?:[^/]+\/)*page\.tsx$/.test(file) &&
        !file.includes("[..."),
    );
    const missingCrumb = dynamicPages.filter(
      (pageFile) => !/<SetCrumb\b/.test(resolveScreenSource(pageFile)),
    );
    expect(
      missingCrumb,
      "Render <SetCrumb label={...} /> on dynamic [param] screens so breadcrumbs show names instead of raw IDs.",
    ).toEqual([]);
  });

  it("no screen table uses a non-standard literal pageSize outside DEFAULT_PAGE_SIZE_OPTIONS", () => {
    const allowed = new Set<number>(DEFAULT_PAGE_SIZE_OPTIONS);
    const violations = tableFiles.flatMap((file) => {
      const source = readFileSync(file, "utf8");
      const issues: string[] = [];
      for (const match of source.matchAll(
        /\bpageSize=\{\s*(-?\d+(?:\.\d+)?)\s*\}/g,
      )) {
        const value = Number(match[1]);
        if (!allowed.has(value)) {
          issues.push(`${file}: literal pageSize={${match[1]}}`);
        }
      }
      return issues;
    });
    expect(
      violations,
      `Use a canonical pageSize from [${DEFAULT_PAGE_SIZE_OPTIONS.join(", ")}] (default 20, compact sub-table 10).`,
    ).toEqual([]);
  });

  it("no screen hides table columns with legacy viewport table-cell utilities", () => {
    const legacyHideRe =
      /(?:^|[\s"'`])(?:sm|md|lg|xl|2xl):table-cell(?=$|[\s"'`])/;
    const violations = screenFiles.filter((file) =>
      legacyHideRe.test(readFileSync(file, "utf8")),
    );
    expect(
      violations,
      "Replace legacy hidden sm:table-cell / md:table-cell / lg:table-cell classes with column meta.priority (1..4).",
    ).toEqual([]);
  });

  it("no screen CappedList passes an excessive literal cap above 20", () => {
    const violations = screenFiles.flatMap((file) => {
      const source = readFileSync(file, "utf8");
      if (!/<CappedList\b/.test(source)) return [];
      const issues: string[] = [];
      for (const match of source.matchAll(
        /<CappedList\b[^<]*?\bcap=\{\s*(\d+)\s*\}/g,
      )) {
        const cap = Number(match[1]);
        if (cap > 20) {
          issues.push(`${file}: CappedList cap={${cap}}`);
        }
      }
      return issues;
    });
    expect(
      violations,
      "Keep CappedList cap <= 20 (recommended 5-10); use DataTable or ListTable for larger collections.",
    ).toEqual([]);
  });
});

describe("Ashy typography ESLint guardrails (FIX-16)", () => {
  const SCREEN_PATH = "app/demo/(ashy)/_components/typo-guardrail-fixture.tsx";
  const EXAMPLE_PATH = "components/examples/typo-guardrail-fixture.tsx";
  const DOCS_PATH = "app/(docs)/foundations/typo-guardrail-fixture.tsx";
  const KIT_PATH = "components/kit/typo-guardrail-fixture.tsx";
  let eslint: ESLint;

  beforeAll(async () => {
    eslint = new ESLint({ cwd: process.cwd() });
    // The first run loads the config and every plugin; no test should pay for it.
    await eslint.lintText("", { filePath: "app/warm-up.tsx" });
  }, 60_000);

  async function lint(code: string, filePath = SCREEN_PATH) {
    const [result] = await eslint.lintText(code, { filePath });
    return result.messages.filter((m) => m.ruleId === "no-restricted-syntax");
  }

  it("asks a menu item for its promise, so the row can show that it is busy", async () => {
    const item = (arrow: string) =>
      lint(`export const items = [{ label: "Mute", onSelect: ${arrow} }]\n`);
    expect(await item("() => void mute(rule)")).toHaveLength(1);
    expect(await item("() => mute(rule)")).toEqual([]);
    expect(await item("() => setOpen(true)")).toEqual([]);
  });

  it("bans arbitrary text-[...], leading-[...], and tracking-[...] across screens, docs, and primitives without duplicate px messages, while allowing CSS-var syntax and leading-[inherit]", async () => {
    for (const filePath of [SCREEN_PATH, DOCS_PATH, KIT_PATH]) {
      const badPx = await lint(
        `export function S() { return <span className="text-[11px]">hi</span> }\n`,
        filePath,
      );
      expect(badPx).toHaveLength(1);
      expect(badPx[0].message).toContain("arbitrary typography bracket");

      const badRem = await lint(
        `export function S() { return <span className="text-[0.7rem] leading-[1.35] tracking-[0.04em]">hi</span> }\n`,
        filePath,
      );
      expect(
        badRem.some((m) => m.message.includes("arbitrary typography bracket")),
      ).toBe(true);
    }

    const allowed = await lint(
      `export function S() { return <span className="text-(length:--pill-text) leading-(--pill-leading) [&>div]:leading-[inherit] text-xs">hi</span> }\n`,
      KIT_PATH,
    );
    expect(allowed).toEqual([]);
  });

  it("bans uppercase in class hosts and tracking-wide/wider/widest globally, while allowing tracking-tight, tracking-normal, and English prose", async () => {
    for (const filePath of [SCREEN_PATH, DOCS_PATH, KIT_PATH]) {
      const badCase = await lint(
        `export function S() { return <span className="text-xs uppercase">status</span> }\n`,
        filePath,
      );
      expect(badCase.some((m) => m.message.includes("sentence case"))).toBe(
        true,
      );

      const badCnCase = await lint(
        `import { cn } from "@/lib/utils"\nexport const cls = cn("text-xs uppercase")\n`,
        filePath,
      );
      expect(badCnCase.some((m) => m.message.includes("sentence case"))).toBe(
        true,
      );

      const badTracking = await lint(
        `export function S() { return <span className="tracking-widest">Cmd+K</span> }\n`,
        filePath,
      );
      expect(
        badTracking.some((m) => m.message.includes("wide letter-spacing")),
      ).toBe(true);
    }

    const allowed = await lint(
      `export function S() { return <p className="tracking-tight text-sm">Include at least one uppercase letter.</p> }\n`,
      SCREEN_PATH,
    );
    expect(allowed).toEqual([]);
  });

  it("bans off-scale weights globally and ad-hoc font-semibold in screens while allowing font-semibold in kit and docs", async () => {
    for (const weight of [
      "font-thin",
      "font-extralight",
      "font-light",
      "font-bold",
      "font-extrabold",
      "font-black",
    ]) {
      const bad = await lint(
        `export function S() { return <span className="${weight}">hi</span> }\n`,
        KIT_PATH,
      );
      expect(
        bad.some((m) => m.message.includes("off-scale font weights")),
      ).toBe(true);
    }

    const badScreenSemi = await lint(
      `export function S() { return <span className="font-semibold">Title</span> }\n`,
      SCREEN_PATH,
    );
    expect(
      badScreenSemi.some((m) => m.message.includes("ad-hoc font-semibold")),
    ).toBe(true);

    const badExampleSemi = await lint(
      `export function S() { return <span className="font-semibold">Title</span> }\n`,
      EXAMPLE_PATH,
    );
    expect(
      badExampleSemi.some((m) => m.message.includes("ad-hoc font-semibold")),
    ).toBe(true);

    const goodKitSemi = await lint(
      `export function Heading() { return <h2 className="font-heading text-base font-semibold">Title</h2> }\n`,
      KIT_PATH,
    );
    expect(goodKitSemi).toEqual([]);

    const goodDocsSemi = await lint(
      `export function DocHeading() { return <h2 className="font-heading text-base font-semibold">Title</h2> }\n`,
      DOCS_PATH,
    );
    expect(goodDocsSemi).toEqual([]);
  });

  it("bans raw h1-h6 elements in screens and examples while allowing them in kit primitives and docs", async () => {
    for (const tag of ["h1", "h2", "h3", "h4", "h5", "h6"]) {
      const bad = await lint(
        `export function S() { return <${tag}>Heading</${tag}> }\n`,
        SCREEN_PATH,
      );
      expect(bad.some((m) => m.message.includes("No raw <h1>-<h6>"))).toBe(
        true,
      );
    }

    const badExample = await lint(
      `export function S() { return <h3>Steps</h3> }\n`,
      EXAMPLE_PATH,
    );
    expect(badExample.some((m) => m.message.includes("No raw <h1>-<h6>"))).toBe(
      true,
    );

    const goodKit = await lint(
      `export function S() { return <h2>Section</h2> }\n`,
      KIT_PATH,
    );
    expect(goodKit).toEqual([]);

    const goodDocs = await lint(
      `export function S() { return <h3>Guide</h3> }\n`,
      DOCS_PATH,
    );
    expect(goodDocs).toEqual([]);
  });

  it("bans typography overrides on heading/description primitives in screens while allowing semantic color and layout classes", async () => {
    const primitives = [
      "CardTitle",
      "DialogTitle",
      "AlertDialogTitle",
      "SheetTitle",
      "DrawerTitle",
      "Section",
      "ItemDescription",
    ];
    for (const primitive of primitives) {
      const badSize = await lint(
        `export function S() { return <${primitive} className="text-lg">Title</${primitive}> }\n`,
        SCREEN_PATH,
      );
      expect(
        badSize.some((m) => m.message.includes("No typography overrides")),
        `${primitive} text-lg should be flagged`,
      ).toBe(true);
    }

    const badVariants = [
      `export function S() { return <CardTitle className="text-sm/5">Title</CardTitle> }\n`,
      `export function S() { return <CardTitle className="font-medium">Title</CardTitle> }\n`,
      `export function S() { return <DialogTitle className="font-mono">id-1</DialogTitle> }\n`,
      `export function S() { return <AlertDialogTitle className="leading-5">Warn</AlertDialogTitle> }\n`,
      `export function S() { return <ItemDescription className="tracking-tight">Desc</ItemDescription> }\n`,
    ];
    for (const code of badVariants) {
      const bad = await lint(code, SCREEN_PATH);
      expect(
        bad.some((m) => m.message.includes("No typography overrides")),
      ).toBe(true);
    }

    const allowed = await lint(
      `export function S() {
        return (
          <>
            <CardTitle className="text-muted-foreground truncate min-w-0">Title</CardTitle>
            <DialogTitle className="text-foreground text-balance">Dialog</DialogTitle>
            <ItemDescription className="text-danger-fg line-clamp-1">Failed</ItemDescription>
            <Section title="Overview" className="min-w-0">Body</Section>
          </>
        )
      }\n`,
      SCREEN_PATH,
    );
    expect(allowed).toEqual([]);
  });

  it("bans !important typography overrides (both leading and trailing !) while allowing text-clip!", async () => {
    const badSnippets = [
      `<span className="!text-sm">a</span>`,
      `<span className="text-lg!">a</span>`,
      `<span className="sm:!font-medium">a</span>`,
      `<span className="font-medium!">a</span>`,
      `<span className="!leading-5">a</span>`,
      `<span className="leading-4!">a</span>`,
      `<span className="!tracking-tight">a</span>`,
      `<span className="tracking-normal!">a</span>`,
    ];
    for (const jsx of badSnippets) {
      const bad = await lint(
        `export function S() { return ${jsx} }\n`,
        KIT_PATH,
      );
      expect(
        bad.some((m) =>
          m.message.includes("No !important typography overrides"),
        ),
        `${jsx} should be flagged`,
      ).toBe(true);
    }

    const allowed = await lint(
      `export function S() { return <span className="truncate group-data-[collapsible=icon]:text-clip!">Label</span> }\n`,
      KIT_PATH,
    );
    expect(allowed).toEqual([]);
  });
});
