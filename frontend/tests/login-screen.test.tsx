import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";

import { LoginScreen } from "@/components/kit/login-screen";

vi.mock("next/navigation", () => ({ usePathname: () => "/login" }));

describe("sign-in before the page's scripts have loaded", () => {
  it("never submits natively and signs in with what was typed early", async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    const ui = <LoginScreen product="Aegis" onSubmit={onSubmit} />;
    const container = document.createElement("div");
    document.body.append(container);
    container.innerHTML = renderToString(ui);
    // As a plain GET the password would end up in the address and the logs.
    expect(container.querySelector("form")!.method).toBe("dialog");

    const user = screen.getByLabelText<HTMLInputElement>("Username");
    const password = screen.getByLabelText<HTMLInputElement>("Password");
    user.value = "early.operator";
    password.value = "typed early";
    render(ui, { container, hydrate: true });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    await waitFor(() =>
      expect(onSubmit).toHaveBeenCalledWith(
        { username: "early.operator", password: "typed early" },
        "/",
      ),
    );
    container.remove();
  });

  it("the SSO portal has the same sign-in screen", () => {
    const copy = "components/kit/login-screen.tsx";
    expect(readFileSync(`../portal/${copy}`, "utf8")).toBe(
      readFileSync(copy, "utf8"),
    );
  });
});
