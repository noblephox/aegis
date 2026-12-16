import { fireEvent, render, screen } from "@testing-library/react"
import { beforeAll, describe, expect, it, vi } from "vitest"

import { FormField, FormGrid } from "@/components/kit/form-layout"
import { useFormState } from "@/components/kit/form-state"
import { Pager } from "@/components/kit/pager"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Slider } from "@/components/ui/slider"
import { Switch } from "@/components/ui/switch"
import { partsCaption, seriesCaption, trendCaption } from "@/lib/chart-caption"

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn()
})

/*
 * Keyboard and screen-reader guards (review round B): the Pager's page-wide
 * arrows, a field's note tied to its control, the Slider's focus ring, the
 * figures charts read out, the form's two columns.
 */

describe("Pager arrows are a fallback", () => {
  it("never turns the page while focus is in a toolbar or a tab list", () => {
    const onPrev = vi.fn()
    const onNext = vi.fn()
    render(
      <div>
        <div role="toolbar" aria-label="Query filters">
          <div role="group" tabIndex={0} aria-label="Level filter" />
        </div>
        <div role="tablist" aria-label="Tabs">
          <button type="button" role="tab" aria-selected>
            Tab
          </button>
        </div>
        <button type="button">Plain</button>
        <Pager
          total={48}
          offset={15}
          count={15}
          hasPrev
          hasNext
          onPrev={onPrev}
          onNext={onNext}
        />
      </div>
    )
    for (const el of [
      screen.getByRole("group", { name: "Level filter" }),
      screen.getByRole("tab"),
    ]) {
      el.focus()
      fireEvent.keyDown(el, { key: "ArrowRight" })
      fireEvent.keyDown(el, { key: "ArrowLeft" })
    }
    expect(onNext).not.toHaveBeenCalled()
    expect(onPrev).not.toHaveBeenCalled()

    // Nothing that uses arrows has focus: the page turns.
    const plain = screen.getByRole("button", { name: "Plain" })
    plain.focus()
    fireEvent.keyDown(plain, { key: "ArrowRight" })
    expect(onNext).toHaveBeenCalledTimes(1)
  })
})

describe("FormField ties its note to the control", () => {
  function NameForm() {
    const { form, formRef } = useFormState(
      { name: "alpha" },
      {
        name: {
          label: "Name",
          check: (v: string) => (v.includes(" ") ? "No spaces" : null),
        },
      }
    )
    return (
      <form
        ref={formRef}
        noValidate
        onSubmit={(event) => {
          event.preventDefault()
          form.check()
        }}
      >
        <FormField form={form} name="name" id="item-name" hint="Lowercase">
          {({ id, value, onChange, invalid }) => (
            <Input
              id={id}
              value={value}
              aria-invalid={invalid}
              onChange={(e) => onChange(e.target.value)}
            />
          )}
        </FormField>
        <button type="submit">Save</button>
      </form>
    )
  }

  it("points aria-describedby at the hint, the old value, then the error, and keeps undo beside the error", () => {
    render(<NameForm />)
    const input = screen.getByRole("textbox")
    expect(input).toHaveAccessibleDescription("Lowercase")

    fireEvent.change(input, { target: { value: "a b" } })
    expect(input).toHaveAccessibleDescription("Was alpha")

    fireEvent.click(screen.getByRole("button", { name: "Save" }))
    expect(input).toHaveAccessibleDescription("No spaces")
    expect(screen.getByRole("alert")).toHaveTextContent("No spaces")
    // The way back stays where it was useful: beside the error.
    expect(screen.getByRole("button", { name: "Undo Name" })).toBeTruthy()

    fireEvent.click(screen.getByRole("button", { name: "Undo Name" }))
    expect(input).toHaveValue("alpha")
    expect(input).toHaveAccessibleDescription("Lowercase")
  })

  it("attaches aria-describedby to the interactive switch, not its hidden input", () => {
    function SwitchForm() {
      const { form } = useFormState(
        { digestEnabled: true },
        { digestEnabled: { label: "Daily summary digest" } }
      )
      return (
        <FormField
          form={form}
          name="digestEnabled"
          id="digest-enabled"
          layout="switch"
          hint="Send one daily rollup"
        >
          {({ id, value, onChange }) => (
            <Switch id={id} checked={value} onCheckedChange={onChange} />
          )}
        </FormField>
      )
    }

    const { container } = render(<SwitchForm />)
    const sw = screen.getByRole("switch")
    const hidden = container.querySelector("input[aria-hidden='true']")!
    expect(sw).toHaveAttribute("aria-describedby", "digest-enabled-note")
    expect(sw).toHaveAccessibleDescription("Send one daily rollup")
    expect(hidden).not.toHaveAttribute("aria-describedby")

    fireEvent.click(sw)
    expect(sw).toHaveAttribute("aria-describedby", "digest-enabled-note")
    expect(sw).toHaveAccessibleDescription("Was on")
    expect(hidden).not.toHaveAttribute("aria-describedby")
  })
})

describe("Slider", () => {
  it("rings the thumb when its hidden input has focus", () => {
    const { container } = render(<Slider aria-label="Rate" value={40} />)
    const thumb = container.querySelector('[data-slot="slider-thumb"]')!
    // Focus is on the thumb's <input>, never the thumb itself.
    expect(thumb.className).toContain("has-[:focus-visible]:ring-2")
  })
})

describe("FormGrid", () => {
  it("goes two columns from 52rem of form (a 1024px tablet in landscape)", () => {
    const { container } = render(<FormGrid left={<div />} right={<div />} />)
    const grid = container.querySelector('[data-slot="form-grid"]')!
    expect(grid.className).toContain("@min-[52rem]/form:grid-cols-2")
  })
})

describe("chart captions are built from the data", () => {
  it("series: range, latest, high and low", () => {
    const text = seriesCaption(
      [
        { at: "Mon", rps: 10 },
        { at: "Tue", rps: 30 },
        { at: "Wed", rps: 20 },
      ],
      "at",
      [{ key: "rps", label: "Requests" }],
      (v) => String(v)
    )
    expect(text).toBe(
      "From Mon to Wed, 3 points. Requests: latest 20, high 30 at Tue, low 10 at Mon."
    )
    expect(seriesCaption([], "at", [], String)).toBe("No data.")
  })

  it("parts: the total and each part's figure and share", () => {
    expect(
      partsCaption(
        [
          { label: "Ok", value: 3 },
          { label: "Failed", value: 1 },
          { label: "Skipped", value: 0 },
        ],
        String,
        (r) => `${Math.round(r * 100)}%`,
        "Runs"
      )
    ).toBe("Runs: 4. Ok 3 (75%), Failed 1 (25%).")
  })

  it("trend: from, to, low and high", () => {
    expect(trendCaption([3, 9, 1, 5], String)).toBe(
      "Trend over 4 points: from 3 to 5, low 1, high 9."
    )
  })
})

describe("Field ties its error and hint to the control", () => {
  function Dialogish({ error }: { error?: string }) {
    return (
      <Field data-invalid={Boolean(error) || undefined}>
        <FieldLabel htmlFor="rule-name">Rule name</FieldLabel>
        <Input id="rule-name" aria-describedby="outside" />
        <FieldDescription>Lowercase, with dashes.</FieldDescription>
        {error ? <FieldError>{error}</FieldError> : null}
      </Field>
    )
  }

  it("adds the hint, then the error, and drops the error when it goes", () => {
    const { rerender } = render(
      <>
        <span id="outside">Shown in the list</span>
        <Dialogish />
      </>
    )
    const input = screen.getByLabelText("Rule name")
    expect(input).toHaveAccessibleDescription(
      "Shown in the list Lowercase, with dashes."
    )
    rerender(
      <>
        <span id="outside">Shown in the list</span>
        <Dialogish error="Enter a name" />
      </>
    )
    expect(input).toHaveAccessibleDescription(
      "Shown in the list Lowercase, with dashes. Enter a name"
    )
    rerender(
      <>
        <span id="outside">Shown in the list</span>
        <Dialogish />
      </>
    )
    expect(input).toHaveAccessibleDescription(
      "Shown in the list Lowercase, with dashes."
    )
  })

  it("ties FieldDescription to Switch and Checkbox controls instead of their hidden inputs", () => {
    const { container } = render(
      <>
        <Field orientation="horizontal">
          <FieldLabel htmlFor="sw-opt">Digest</FieldLabel>
          <FieldDescription>Daily summary</FieldDescription>
          <Switch id="sw-opt" />
        </Field>
        <Field orientation="horizontal">
          <FieldLabel htmlFor="cb-opt">Notify</FieldLabel>
          <FieldDescription>Alert on failure</FieldDescription>
          <Checkbox id="cb-opt" />
        </Field>
      </>
    )
    const sw = screen.getByRole("switch")
    const cb = screen.getByRole("checkbox")
    expect(sw).toHaveAccessibleDescription("Daily summary")
    expect(cb).toHaveAccessibleDescription("Alert on failure")
    for (const hidden of container.querySelectorAll("input[aria-hidden='true']")) {
      expect(hidden).not.toHaveAttribute("aria-describedby")
    }
  })
})
