import { render, screen } from "@solidjs/testing-library";
import { describe, expect, it } from "vitest";
import { CostBadge } from "../../src/ui/ai/cost-badge.js";
import * as kitUi from "../../src/ui/index.js";

function descriptors(container: HTMLElement): string {
  return Array.from(container.querySelectorAll("[title], [aria-label]"))
    .map((element) => `${element.getAttribute("title") ?? ""} ${element.getAttribute("aria-label") ?? ""}`)
    .join(" ");
}

describe("CostBadge", () => {
  it("renders a cost-only badge", () => {
    const { container } = render(() => <CostBadge costUsd={1.5} />);
    expect(container.textContent).toContain("$1.50");
    expect(container.textContent).not.toMatch(/tok/i);
  });

  it("renders a token-only badge with the exact count disclosed", () => {
    const { container } = render(() => <CostBadge tokens={1234} />);
    expect(container.textContent).toContain("1.2k");
    expect(descriptors(container)).toContain("1,234");
  });

  it("renders both measurements together", () => {
    const { container } = render(() => <CostBadge costUsd={12.48} tokens={2400} />);
    expect(container.textContent).toContain("$12.48");
    expect(container.textContent).toContain("2.4k");
    expect(descriptors(container)).toContain("2,400");
  });

  it("renders valid zero cost and zero tokens instead of hiding them", () => {
    const { container } = render(() => <CostBadge costUsd={0} tokens={0} />);
    expect(container.textContent).toContain("$0.00");
    expect(container.textContent).toMatch(/0\s?tok/i);
    expect(descriptors(container)).toMatch(/0/);
  });

  it("discloses a partial estimate when pricing coverage is incomplete", () => {
    const partial = render(() => <CostBadge costUsd={0.42} costIncomplete />);
    expect(partial.container.textContent).toMatch(/~|incomplete|partial|estimated/i);
    expect(descriptors(partial.container)).toMatch(/incomplete|partial/i);
    partial.unmount();

    const complete = render(() => <CostBadge costUsd={0.42} />);
    expect(descriptors(complete.container)).not.toMatch(/incomplete|partial/i);
  });

  it("renders nothing when neither measurement is usable", () => {
    const empty = render(() => <CostBadge />);
    expect(empty.container).toBeEmptyDOMElement();
    empty.unmount();

    const invalid = render(() => <CostBadge costUsd={Number.NaN} tokens={-1} />);
    expect(invalid.container).toBeEmptyDOMElement();
    invalid.unmount();

    const negativeCost = render(() => <CostBadge costUsd={-0.01} />);
    expect(negativeCost.container).toBeEmptyDOMElement();
  });

  it("accepts extra classes", () => {
    const { container } = render(() => <CostBadge costUsd={1} class="custom-badge" />);
    expect(container.firstElementChild).toHaveClass("custom-badge");
  });

  it("is exported from the ui entry point", () => {
    expect(typeof kitUi.CostBadge).toBe("function");
    expect(screen).toBeDefined();
  });
});
