import { ESLint } from "eslint"
import { describe, expect, it } from "vitest"

describe("screen import guardrails", () => {
  it("forbids importing PageFrame in screen files", async () => {
    const eslint = new ESLint({ cwd: process.cwd() })
    const [result] = await eslint.lintText(
      `import { PageFrame } from "@/components/kit/page-frame"\nexport function Screen() {\n  return <PageFrame><div>Hello</div></PageFrame>\n}\n`,
      { filePath: "app/demo/(ashy)/_components/example-screen.tsx" }
    )
    const restricted = result.messages.filter(
      (m) => m.ruleId === "no-restricted-imports"
    )
    expect(restricted).toHaveLength(1)
    expect(restricted[0]?.message).toContain("AppShell already wraps routes")
  })
})
