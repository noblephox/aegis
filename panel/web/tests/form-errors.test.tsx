import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { useState } from "react"
import { beforeAll, describe, expect, it, vi } from "vitest"

import { DateField, DateTimeField } from "@/components/kit/date-field"
import { FormBar } from "@/components/kit/form-bar"
import { useFormErrors } from "@/components/kit/form-errors"
import { FormField } from "@/components/kit/form-layout"
import { useFormState } from "@/components/kit/form-state"
import { MultiSelect } from "@/components/kit/multi-select"
import { Field, FieldError } from "@/components/ui/field"
import { ApiError, describeError } from "@/lib/api"

const scrolled = vi.fn()
beforeAll(() => {
  Element.prototype.scrollIntoView = scrolled
})

function Editor({ error }: { error?: unknown }) {
  const { formRef, errors, otherErrors, refuse, fail, clears } = useFormErrors([
    "name",
    "owner",
  ])
  const [name, setName] = useState("")
  const edit = clears("name", setName)
  return (
    <form
      ref={formRef}
      noValidate
      onSubmit={(event) => {
        event.preventDefault()
        if (error) fail(error)
        else refuse({ name: "Name is required." })
      }}
    >
      <Field>
        <input aria-label="Title" />
      </Field>
      <Field data-invalid={Boolean(errors.name) || undefined}>
        <input
          aria-label="Name"
          value={name}
          aria-invalid={Boolean(errors.name) || undefined}
          onChange={(event) => edit(event.target.value)}
        />
        {errors.name ? <FieldError>{errors.name}</FieldError> : null}
      </Field>
      <FormBar status="Unsaved changes" errors={otherErrors}>
        <button type="submit">Save</button>
      </FormBar>
    </form>
  )
}

describe("useFormErrors", () => {
  it("a refused save puts the cursor in the first wrong field, its message shown once, until it is edited", async () => {
    render(<Editor />)
    fireEvent.click(screen.getByRole("button", { name: "Save" }))
    const name = screen.getByLabelText("Name")
    await waitFor(() => expect(name).toHaveFocus())
    expect(scrolled).toHaveBeenCalled()
    expect(screen.getAllByText("Name is required.")).toHaveLength(1)

    fireEvent.change(name, { target: { value: "x" } })
    expect(screen.queryByText("Name is required.")).toBeNull()
    expect(name).not.toHaveAttribute("aria-invalid")

    // Refused again: the cursor comes back.
    name.blur()
    fireEvent.click(screen.getByRole("button", { name: "Save" }))
    await waitFor(() => expect(name).toHaveFocus())
  })

  it("an error that is not a 422 is said in the bar", () => {
    const error = new ApiError(500, "The database is down.")
    render(<Editor error={error} />)
    fireEvent.click(screen.getByRole("button", { name: "Save" }))
    expect(screen.getByRole("alert")).toHaveTextContent(describeError(error))
  })
})

describe("MultiSelect in a form", () => {
  it("shows every pick", () => {
    render(
      <MultiSelect
        id="tags"
        aria-label="Tags"
        value={["a", "b", "c"]}
        onChange={() => {}}
        options={["a", "b", "c"].map((value) => ({
          value,
          label: `tag ${value}`,
        }))}
      />
    )
    const trigger = document.getElementById("tags")!
    for (const text of ["tag a", "tag b", "tag c"])
      expect(trigger).toHaveTextContent(text)
  })
})

function Page({
  isNew,
  onSave,
}: {
  isNew?: boolean
  onSave?: (changes: unknown) => void
}) {
  const { form, formRef } = useFormState(
    { name: "alpha", tags: ["a", "b"], size: 4 as number | null },
    {
      name: { label: "Name", check: (v) => (v ? null : "Enter a name") },
      tags: { label: "Tags" },
      size: {
        label: "Size",
        show: (v) => `${v} GB`,
        check: (v) => (v === null ? "Enter a size" : null),
      },
    },
    { isNew }
  )
  return (
    <form
      ref={formRef}
      noValidate
      onSubmit={(event) => {
        event.preventDefault()
        if (form.check()) onSave?.(form.changes)
      }}
    >
      <FormField form={form} name="size" id="size" hint="In gigabytes">
        {({ id, value, onChange, invalid }) => (
          <input
            id={id}
            value={value ?? ""}
            aria-invalid={invalid}
            onChange={(e) => onChange(Number(e.target.value) || null)}
          />
        )}
      </FormField>
      <FormField form={form} name="name" id="name">
        {({ id, value, onChange, invalid }) => (
          <input
            id={id}
            value={value}
            aria-invalid={invalid}
            onChange={(e) => onChange(e.target.value)}
          />
        )}
      </FormField>
      <FormField form={form} name="tags" id="tags-b" optional>
        {({ id, value, onChange }) => (
          <button
            type="button"
            id={id}
            onClick={() => onChange([...value].reverse())}
          >
            Reorder
          </button>
        )}
      </FormField>
      <FormBar form={form}>
        <button type="submit">Save</button>
      </FormBar>
    </form>
  )
}

describe("useFormState", () => {
  const bar = () =>
    document.querySelector("[data-slot=form-bar-status]")!.textContent
  const type = (id: string, value: string) =>
    fireEvent.change(document.getElementById(id)!, { target: { value } })

  it("one press marks every wrong field; the bar names each in page order and leads to it", async () => {
    render(<Page />)
    type("size", "")
    type("name", "")
    fireEvent.click(screen.getByRole("button", { name: "Save" }))
    expect(screen.getByText("Enter a name")).toBeVisible()
    expect(screen.getByText("Enter a size")).toBeVisible()
    // The error takes the hint's place.
    expect(screen.queryByText("In gigabytes")).toBeNull()
    expect(bar()).toBe("2 fields to fix: Name, Size")
    await waitFor(() =>
      expect(document.getElementById("size")).toHaveFocus()
    )
    fireEvent.click(screen.getByRole("button", { name: "Name" }))
    expect(document.getElementById("name")).toHaveFocus()

    type("name", "beta")
    expect(bar()).toBe("1 field to fix: Size")
  })

  it("an edited field says what it was, in its hint's place, and undoes itself", () => {
    const onSave = vi.fn()
    render(<Page onSave={onSave} />)
    expect(bar()).toBe("No changes yet")
    // The same tags in another order: no change.
    fireEvent.click(screen.getByText("Reorder"))
    expect(bar()).toBe("No changes yet")

    type("size", "16")
    type("name", "beta")
    expect(bar()).toBe("2 changes")
    expect(screen.getByText("Was 4 GB")).toBeVisible()
    expect(screen.queryByText("In gigabytes")).toBeNull()

    fireEvent.click(screen.getByRole("button", { name: "Undo Size" }))
    expect(document.getElementById("size")).toHaveValue("4")
    expect(document.getElementById("size")).toHaveFocus()
    expect(screen.getByText("In gigabytes")).toBeVisible()
    expect(bar()).toBe("1 change")

    fireEvent.click(screen.getByRole("button", { name: "Save" }))
    expect(onSave).toHaveBeenCalledWith([
      { name: "name", label: "Name", from: "alpha", to: "beta" },
    ])
  })

  it("a New page has nothing to compare with", () => {
    render(<Page isNew />)
    type("name", "beta")
    expect(screen.queryByText(/^Was /)).toBeNull()
    expect(bar()).toBe("Not created yet")
  })

  it("discard resets DateTimeField invalid time drafts and clears external errors", () => {
    function FreezeForm() {
      const [freezeErr, setFreezeErr] = useState<string | null>(null)
      const { form, formRef } = useFormState(
        { name: "Workspace", freezeAt: "2026-12-19T02:00" },
        {
          name: { label: "Name" },
          freezeAt: { label: "Freeze (UTC)", check: () => freezeErr },
        }
      )
      return (
        <form
          ref={formRef}
          onSubmit={(e) => {
            e.preventDefault()
            form.check()
          }}
        >
          <FormField form={form} name="name" id="f-name">
            {({ id, value, onChange }) => (
              <input
                id={id}
                value={value}
                onChange={(e) => onChange(e.target.value)}
              />
            )}
          </FormField>
          <FormField
            form={form}
            name="freezeAt"
            id="f-freeze"
            error={freezeErr}
          >
            {({ id, value, onChange, invalid }) => (
              <DateTimeField
                id={id}
                label="Freeze (UTC)"
                value={value}
                onChange={onChange}
                onTimeErrorChange={setFreezeErr}
                aria-invalid={invalid}
              />
            )}
          </FormField>
          <FormBar form={form}>
            <button type="button" onClick={form.discard}>
              Discard
            </button>
            <button type="submit">Save</button>
          </FormBar>
        </form>
      )
    }

    render(<FreezeForm />)
    const timeInput = screen.getByRole("textbox", {
      name: "Freeze (UTC) time, HH:MM",
    })
    fireEvent.change(timeInput, { target: { value: "99:99" } })
    fireEvent.blur(timeInput)
    expect(
      screen.getByText("A time from 00:00 to 23:59; 02:00 is still set.")
    ).toBeInTheDocument()

    type("f-name", "Other Change")
    fireEvent.click(screen.getByRole("button", { name: "Discard" }))

    const resetTimeInput = screen.getByRole("textbox", {
      name: "Freeze (UTC) time, HH:MM",
    })
    expect(resetTimeInput).toHaveValue("02:00")
    expect(
      screen.queryByText(/A time from 00:00 to 23:59/)
    ).not.toBeInTheDocument()
  })

  it("clears a refused external check error as soon as the invalid time draft is reverted", () => {
    function FreezeForm() {
      const [freezeErr, setFreezeErr] = useState<string | null>(null)
      const { form, formRef } = useFormState(
        { name: "Workspace", freezeAt: "2026-12-19T02:00" },
        {
          name: { label: "Name" },
          freezeAt: { label: "Freeze (UTC)", check: () => freezeErr },
        }
      )
      return (
        <form
          ref={formRef}
          noValidate
          onSubmit={(e) => {
            e.preventDefault()
            form.check()
          }}
        >
          <FormField form={form} name="name" id="f2-name">
            {({ id, value, onChange }) => (
              <input
                id={id}
                value={value}
                onChange={(e) => onChange(e.target.value)}
              />
            )}
          </FormField>
          <FormField
            form={form}
            name="freezeAt"
            id="f2-freeze"
            error={freezeErr}
          >
            {({ id, value, onChange, invalid }) => (
              <DateTimeField
                id={id}
                label="Freeze (UTC)"
                value={value}
                onChange={onChange}
                onTimeErrorChange={setFreezeErr}
                aria-invalid={invalid}
              />
            )}
          </FormField>
          <FormBar form={form}>
            <button type="submit">Save</button>
          </FormBar>
        </form>
      )
    }

    render(<FreezeForm />)
    type("f2-name", "Valid Edit")
    const timeInput = screen.getByRole("textbox", {
      name: "Freeze (UTC) time, HH:MM",
    })
    fireEvent.change(timeInput, { target: { value: "99:99" } })
    fireEvent.blur(timeInput)
    fireEvent.click(screen.getByRole("button", { name: "Save" }))
    expect(bar()).toBe("1 field to fix: Freeze (UTC)")

    fireEvent.change(timeInput, { target: { value: "" } })
    fireEvent.blur(timeInput)
    expect(timeInput).toHaveValue("02:00")
    expect(
      screen.queryByText(/A time from 00:00 to 23:59/)
    ).not.toBeInTheDocument()
    expect(
      document.querySelector("[data-name='freezeAt']")
    ).not.toHaveAttribute("data-invalid")
    expect(bar()).toBe("1 change")
  })

  it("refuses submit when DateTimeField holds an unblurred invalid time draft", () => {
    const onSave = vi.fn()
    function UnblurredFreezeForm() {
      const [freezeErr, setFreezeErr] = useState<string | null>(null)
      const { form, formRef } = useFormState(
        { name: "Workspace", freezeAt: "2026-12-19T02:00" },
        {
          name: { label: "Name" },
          freezeAt: { label: "Freeze (UTC)", check: () => freezeErr },
        }
      )
      return (
        <form
          ref={formRef}
          noValidate
          onSubmit={(e) => {
            e.preventDefault()
            if (form.check()) onSave(form.draft)
          }}
        >
          <FormField form={form} name="name" id="f3-name">
            {({ id, value, onChange }) => (
              <input
                id={id}
                value={value}
                onChange={(e) => onChange(e.target.value)}
              />
            )}
          </FormField>
          <FormField
            form={form}
            name="freezeAt"
            id="f3-freeze"
            error={freezeErr}
          >
            {({ id, value, onChange, invalid }) => (
              <DateTimeField
                id={id}
                label="Freeze (UTC)"
                value={value}
                onChange={onChange}
                onTimeErrorChange={setFreezeErr}
                aria-invalid={invalid}
              />
            )}
          </FormField>
          <FormBar form={form}>
            <button type="submit">Save</button>
          </FormBar>
        </form>
      )
    }

    render(<UnblurredFreezeForm />)
    type("f3-name", "Direct Submit")
    const timeInput = screen.getByRole("textbox", {
      name: "Freeze (UTC) time, HH:MM",
    })
    fireEvent.change(timeInput, { target: { value: "99:99" } })

    // Submit without blurring timeInput first (matches Enter / Ctrl+S / direct Save click).
    fireEvent.submit(timeInput.closest("form")!)
    expect(onSave).not.toHaveBeenCalled()
    expect(bar()).toBe("1 field to fix: Freeze (UTC)")
    expect(
      screen.getByText("A time from 00:00 to 23:59; 02:00 is still set.")
    ).toBeInTheDocument()
    expect(document.querySelector("[data-name='freezeAt']")).toHaveAttribute(
      "data-invalid",
      "true"
    )

    // Clearing the invalid draft and submitting immediately reverts and saves cleanly.
    fireEvent.change(timeInput, { target: { value: "" } })
    fireEvent.submit(timeInput.closest("form")!)
    expect(timeInput).toHaveValue("02:00")
    expect(onSave).toHaveBeenCalledWith({
      name: "Direct Submit",
      freezeAt: "2026-12-19T02:00",
    })
  })

  it("passes from/to role to show so secret fields distinguish old and new values in changes", () => {
    const onSave = vi.fn()
    function SecretForm() {
      const { form } = useFormState(
        { signingKey: "wk_old" },
        {
          signingKey: {
            label: "Webhook signing key",
            show: (_value, role) => (role === "to" ? "new key" : "current"),
          },
        }
      )
      return (
        <div>
          <button
            type="button"
            onClick={() => form.set("signingKey", "wk_new")}
          >
            Rotate
          </button>
          <button type="button" onClick={() => onSave(form.changes)}>
            Inspect
          </button>
        </div>
      )
    }

    render(<SecretForm />)
    fireEvent.click(screen.getByRole("button", { name: "Rotate" }))
    fireEvent.click(screen.getByRole("button", { name: "Inspect" }))
    expect(onSave).toHaveBeenCalledWith([
      {
        name: "signingKey",
        label: "Webhook signing key",
        from: "current",
        to: "new key",
      },
    ])
  })

  it("P1-2 & P1-6: invalid DateTimeField time marks only HH:MM input invalid, wires aria-describedby, focuses HH:MM on Save, and enables Discard/FormBar problems", async () => {
    function FreezeForm() {
      const [freezeErr, setFreezeErr] = useState<string | null>(null)
      const { form, formRef } = useFormState(
        { name: "Workspace", freezeAt: "2026-12-19T02:00" },
        {
          name: { label: "Name" },
          freezeAt: { label: "Freeze (UTC)", check: () => freezeErr },
        }
      )
      return (
        <form
          ref={formRef}
          noValidate
          onSubmit={(e) => {
            e.preventDefault()
            form.check()
          }}
        >
          <FormField form={form} name="name" id="p1-name">
            {({ id, value, onChange }) => (
              <input
                id={id}
                value={value}
                onChange={(e) => onChange(e.target.value)}
              />
            )}
          </FormField>
          <FormField
            form={form}
            name="freezeAt"
            id="p1-freeze"
            error={freezeErr}
          >
            {({ id, value, onChange, invalid }) => (
              <DateTimeField
                id={id}
                label="Freeze (UTC)"
                value={value}
                onChange={onChange}
                onTimeErrorChange={setFreezeErr}
                aria-invalid={invalid}
              />
            )}
          </FormField>
          <FormBar form={form}>
            <button
              type="button"
              disabled={!form.dirty}
              onClick={form.discard}
            >
              Discard
            </button>
            <button type="submit" disabled={!form.dirty}>
              Save
            </button>
          </FormBar>
        </form>
      )
    }

    render(<FreezeForm />)
    const dateBtn = document.getElementById("p1-freeze")!
    const timeInput = screen.getByRole("textbox", {
      name: "Freeze (UTC) time, HH:MM",
    })
    const discardBtn = screen.getByRole("button", { name: "Discard" })
    const saveBtn = screen.getByRole("button", { name: "Save" })

    expect(discardBtn).toBeDisabled()
    expect(bar()).toBe("No changes yet")

    // Invalid time alone updates FormBar and enables Discard/Save.
    fireEvent.change(timeInput, { target: { value: "25:99" } })
    fireEvent.blur(timeInput)

    await waitFor(() => expect(bar()).toBe("1 field to fix: Freeze (UTC)"))
    expect(discardBtn).not.toBeDisabled()
    expect(saveBtn).not.toBeDisabled()

    // Only HH:MM input is aria-invalid, and it has aria-describedby pointing to FieldError.
    expect(dateBtn).not.toHaveAttribute("aria-invalid")
    expect(timeInput).toHaveAttribute("aria-invalid", "true")
    expect(timeInput).toHaveAttribute("aria-describedby", "p1-freeze-note")
    expect(timeInput).toHaveAccessibleDescription(
      "A time from 00:00 to 23:59; 02:00 is still set."
    )

    // Save refusal focuses the HH:MM input, not the valid DateField button.
    fireEvent.click(saveBtn)
    await waitFor(() => expect(timeInput).toHaveFocus())

    // Discard clears the invalid draft and restores clean bar state.
    fireEvent.click(discardBtn)
    const resetTimeInput = screen.getByRole("textbox", {
      name: "Freeze (UTC) time, HH:MM",
    })
    expect(resetTimeInput).toHaveValue("02:00")
    await waitFor(() => expect(bar()).toBe("No changes yet"))
    expect(discardBtn).toBeDisabled()
  })

  it("P1-3: clicking FormField label for DateField or DateTimeField does not open the calendar popover", () => {
    function DateForm() {
      const { form } = useFormState(
        { maint: "2026-12-15", freezeAt: "2026-12-19T02:00" },
        {
          maint: { label: "Maintenance" },
          freezeAt: { label: "Freeze (UTC)" },
        }
      )
      return (
        <form>
          <FormField form={form} name="maint" id="p1-3-maint">
            {({ id, labelId, value, onChange }) => (
              <DateField
                id={id}
                labelledBy={labelId}
                value={value}
                onChange={onChange}
              />
            )}
          </FormField>
          <FormField form={form} name="freezeAt" id="p1-3-freeze">
            {({ id, value, onChange }) => (
              <DateTimeField
                id={id}
                label="Freeze (UTC)"
                value={value}
                onChange={onChange}
              />
            )}
          </FormField>
        </form>
      )
    }

    const { container } = render(<DateForm />)
    const maintLabel = container.querySelector<HTMLLabelElement>(
      'label[for="p1-3-maint"]'
    )!
    const freezeLabel = container.querySelector<HTMLLabelElement>(
      'label[for="p1-3-freeze"]'
    )!
    const maintBtn = document.getElementById("p1-3-maint")!
    const freezeBtn = document.getElementById("p1-3-freeze")!

    const maintEvent = new MouseEvent("click", {
      bubbles: true,
      cancelable: true,
    })
    maintLabel.dispatchEvent(maintEvent)
    expect(maintEvent.defaultPrevented).toBe(true)
    expect(maintBtn).toHaveAttribute("aria-expanded", "false")

    const freezeEvent = new MouseEvent("click", {
      bubbles: true,
      cancelable: true,
    })
    freezeLabel.dispatchEvent(freezeEvent)
    expect(freezeEvent.defaultPrevented).toBe(true)
    expect(freezeBtn).toHaveAttribute("aria-expanded", "false")
  })

  it("P1-11 & P1-12: unblurred invalid DateTimeField draft marks form dirty, validates on Cmd+S/submit with HH:MM focus, and keeps valid DateField text-foreground", async () => {
    function CleanFreezeForm() {
      const [freezeErr, setFreezeErr] = useState<string | null>(null)
      const { form, formRef } = useFormState(
        { name: "Workspace", freezeAt: "2026-12-19T02:00" },
        {
          name: { label: "Name" },
          freezeAt: { label: "Freeze (UTC)", check: () => freezeErr },
        }
      )
      return (
        <form
          ref={formRef}
          noValidate
          onSubmit={(e) => {
            e.preventDefault()
            form.check()
          }}
        >
          <FormField
            form={form}
            name="freezeAt"
            id="p1-11-freeze"
            error={freezeErr}
          >
            {({ id, value, onChange, invalid }) => (
              <DateTimeField
                id={id}
                label="Freeze (UTC)"
                value={value}
                onChange={onChange}
                onTimeErrorChange={setFreezeErr}
                aria-invalid={invalid}
              />
            )}
          </FormField>
          <FormBar form={form}>
            <button
              type="button"
              disabled={!form.dirty}
              onClick={form.discard}
            >
              Discard
            </button>
            <button type="submit" disabled={!form.dirty}>
              Save
            </button>
          </FormBar>
        </form>
      )
    }

    render(<CleanFreezeForm />)
    const dateBtn = document.getElementById("p1-11-freeze")!
    const timeInput = screen.getByRole("textbox", {
      name: "Freeze (UTC) time, HH:MM",
    })
    const discardBtn = screen.getByRole("button", { name: "Discard" })
    const saveBtn = screen.getByRole("button", { name: "Save" })

    expect(bar()).toBe("No changes yet")
    expect(saveBtn).toBeDisabled()
    expect(discardBtn).toBeDisabled()

    // Unblurred invalid draft marks form dirty and enables Save/Discard.
    timeInput.focus()
    fireEvent.change(timeInput, { target: { value: "25:99" } })
    expect(bar()).toBe("1 change")
    expect(saveBtn).not.toBeDisabled()
    expect(discardBtn).not.toBeDisabled()

    // Submitting without blurring validates, surfaces error, keeps focus on HH:MM,
    // and keeps the valid DateField trigger in neutral text-foreground.
    fireEvent.submit(timeInput.closest("form")!)
    await waitFor(() => expect(bar()).toBe("1 field to fix: Freeze (UTC)"))
    expect(timeInput).toHaveAttribute("aria-invalid", "true")
    expect(dateBtn).not.toHaveAttribute("aria-invalid")
    expect(dateBtn).toHaveClass("text-foreground")
    await waitFor(() => expect(timeInput).toHaveFocus())

    // Reverting to the original valid time clears dirty and returns to clean state.
    fireEvent.change(timeInput, { target: { value: "02:00" } })
    await waitFor(() => expect(bar()).toBe("No changes yet"))
    expect(saveBtn).toBeDisabled()
    expect(discardBtn).toBeDisabled()
  })

  it("P1-16: Undo button prevents mousedown blur so clicking Undo while DateTimeField has an unblurred invalid time reverts on the first click without error flash", async () => {
    const onTimeErrorSpy = vi.fn()
    function FreezeUndoForm() {
      const [freezeErr, setFreezeErr] = useState<string | null>(null)
      const { form, formRef } = useFormState(
        { freezeAt: "2026-12-19T02:00" },
        {
          freezeAt: { label: "Freeze (UTC)", check: () => freezeErr },
        }
      )
      return (
        <form ref={formRef} noValidate>
          <FormField
            form={form}
            name="freezeAt"
            id="p1-16-freeze"
            error={freezeErr}
          >
            {({ id, value, onChange, invalid }) => (
              <DateTimeField
                id={id}
                label="Freeze (UTC)"
                value={value}
                onChange={onChange}
                onTimeErrorChange={(err) => {
                  onTimeErrorSpy(err)
                  setFreezeErr(err)
                }}
                aria-invalid={invalid}
              />
            )}
          </FormField>
          <button
            type="button"
            onClick={() => form.set("freezeAt", "2026-12-22T02:00")}
          >
            Change date
          </button>
          <FormBar form={form}>
            <button type="submit" disabled={!form.dirty}>
              Save
            </button>
          </FormBar>
        </form>
      )
    }

    render(<FreezeUndoForm />)
    fireEvent.click(screen.getByRole("button", { name: "Change date" }))
    const dateBtn = document.getElementById("p1-16-freeze")!
    const timeInput = screen.getByRole("textbox", {
      name: "Freeze (UTC) time, HH:MM",
    })
    const undoBtn = screen.getByRole("button", { name: "Undo Freeze (UTC)" })

    // Focus HH:MM and type an unblurred invalid time.
    timeInput.focus()
    fireEvent.change(timeInput, { target: { value: "25:99" } })
    onTimeErrorSpy.mockClear()

    // mousedown on Undo must be defaultPrevented so HH:MM does not blur and swap/shift FieldNote.
    const downEvent = new MouseEvent("mousedown", {
      bubbles: true,
      cancelable: true,
    })
    undoBtn.dispatchEvent(downEvent)
    expect(downEvent.defaultPrevented).toBe(true)
    expect(document.querySelector('[data-slot="field-was"]')).not.toBeNull()
    expect(document.querySelector('[data-slot="field-error-row"]')).toBeNull()

    // First click reverts both date and time, clears dirty/error without flashing an error, and focuses the field.
    fireEvent.click(undoBtn)
    expect(dateBtn).toHaveTextContent("19 Dec 2026")
    expect(timeInput).toHaveValue("02:00")
    expect(timeInput).not.toHaveAttribute("aria-invalid")
    expect(document.activeElement).toBe(dateBtn)
    expect(onTimeErrorSpy).not.toHaveBeenCalledWith(
      expect.stringContaining("00:00 to 23:59")
    )
    await waitFor(() => expect(bar()).toBe("No changes yet"))
  })
})
