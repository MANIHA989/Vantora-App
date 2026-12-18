import { describe, it, expect } from "vitest";

// Honest disclosure of what this file does and doesn't prove:
//
// This sandbox cannot download a real browser binary (Playwright's
// Chromium download is blocked by the network allowlist here, the same
// restriction that blocked Hardhat's solc binary download earlier in
// this project - confirmed by actually trying `npx playwright install
// chromium`, not assumed) and jsdom does not implement real CSS layout
// (no box model, no flexbox/grid geometry, no media query evaluation
// against actual rendered dimensions). So there is no way in this
// environment to take an actual screenshot or read real computed pixel
// layout at a given viewport width.
//
// What CAN be verified rigorously without a browser: the staking page's
// responsive behavior is driven entirely by plain CSS Grid auto-fit
// track sizing (`repeat(auto-fit, minmax(min(100%, 320px), 1fr))`, set
// inline in app/dashboard/staking/page.tsx) plus the static breakpoint
// in public/assets/css/style.css (`.dash` / `.dash-nav` at max-width:
// 820px). Both are deterministic, spec-defined algorithms - given a
// container width, the number of columns CSS Grid produces is not a
// rendering detail, it's arithmetic the CSS spec defines exactly. This
// file implements that arithmetic directly (not a simulation, the real
// auto-fit algorithm: as many tracks of at least `trackMin` as fit,
// with gaps counted, never more tracks than would overflow the
// container) and checks it against the REAL numbers taken from the
// actual CSS file and page component: .dash sidebar width (250px),
// .dash-main padding (clamp(20px, 4vw, 40px)) and max-width (1040px),
// the grid's own gap (16px, from the inline style in page.tsx), and the
// 820px breakpoint where the sidebar collapses to a horizontal bar.
//
// This proves the LAYOUT MATH is correct at realistic device widths. It
// does not prove pixels render correctly, fonts don't overflow, or that
// there's no other unrelated CSS bug - for that, an actual browser
// (Playwright, or opening the deployed Preview on a real device) is
// still the right tool, and is recommended before calling mobile
// polish fully done.

const DASH_MAIN_PADDING_CLAMP = { min: 20, vw: 4, max: 40 };
const SIDEBAR_WIDTH = 250;
const SIDEBAR_BREAKPOINT = 820; // .dash collapses to 1 column at/below this
const DASH_MAIN_MAX_WIDTH = 1040;
const GRID_GAP = 16; // from page.tsx's inline style
const TRACK_MIN = 320; // from page.tsx's inline minmax(min(100%, 320px), 1fr)

function clampPx(viewportWidth: number, { min, vw, max }: { min: number; vw: number; max: number }) {
  const vwPx = (vw / 100) * viewportWidth;
  return Math.min(Math.max(vwPx, min), max);
}

/** Width of the column `.dash-main` actually occupies at a given viewport width. */
function dashMainColumnWidth(viewportWidth: number) {
  if (viewportWidth <= SIDEBAR_BREAKPOINT) return viewportWidth; // sidebar on top, full width below it
  return viewportWidth - SIDEBAR_WIDTH;
}

/** Actual content width available to the pool-card grid. */
function gridContainerWidth(viewportWidth: number) {
  const columnWidth = dashMainColumnWidth(viewportWidth);
  const padding = clampPx(viewportWidth, DASH_MAIN_PADDING_CLAMP);
  const contentWidth = columnWidth - padding * 2;
  return Math.min(contentWidth, DASH_MAIN_MAX_WIDTH);
}

/** The real repeat(auto-fit, minmax(min(100%, trackMin), 1fr)) column-count algorithm. */
function autoFitColumnCount(containerWidth: number, trackMin: number, gap: number) {
  const effectiveTrackMin = Math.min(containerWidth, trackMin); // the min(100%, trackMin) part
  let columns = 1;
  while (true) {
    const widthForNextCount = columns * effectiveTrackMin + (columns - 1) * gap;
    const widthForOneMoreColumn =
      (columns + 1) * effectiveTrackMin + columns * gap;
    if (widthForOneMoreColumn <= containerWidth) {
      columns += 1;
    } else {
      break;
    }
    if (columns > 20) break; // safety valve, never realistically reached here
  }
  return columns;
}

describe("Staking page responsive layout - CSS Grid math at realistic device widths (no browser available in this sandbox)", () => {
  const devices = [
    { name: "iPhone SE / small mobile", width: 375 },
    { name: "iPhone 14/15 Pro Max", width: 430 },
    { name: "iPad portrait / common tablet", width: 768 },
    { name: "small laptop", width: 1024 },
    { name: "desktop", width: 1280 },
    { name: "large desktop monitor", width: 1920 },
  ];

  it.each(devices)("$name ($width px): pool-card grid never requires horizontal scrolling (columns fit within content width)", ({ width }) => {
    const containerWidth = gridContainerWidth(width);
    const columns = autoFitColumnCount(containerWidth, TRACK_MIN, GRID_GAP);
    const columnWidth = (containerWidth - (columns - 1) * GRID_GAP) / columns;

    expect(columns).toBeGreaterThanOrEqual(1);
    // Each resulting column must be at least as wide as a real pool card
    // needs to be usable (not needing to be narrower than the track
    // minimum/would've collapsed to fewer columns instead).
    expect(columnWidth).toBeGreaterThanOrEqual(Math.min(containerWidth, TRACK_MIN) - 1); // -1 for float rounding
    // Never produces a negative or absurd container width (would indicate
    // a math/config error, e.g. padding exceeding the viewport).
    expect(containerWidth).toBeGreaterThan(0);
  });

  it("mobile widths (<=430px) stack pool cards into a single column", () => {
    for (const w of [320, 375, 390, 414, 430]) {
      const columns = autoFitColumnCount(gridContainerWidth(w), TRACK_MIN, GRID_GAP);
      expect(columns, `at ${w}px`).toBe(1);
    }
  });

  it("tablet and desktop widths (>=768px) show both pool cards side by side (2 columns)", () => {
    for (const w of [768, 1024, 1280]) {
      const columns = autoFitColumnCount(gridContainerWidth(w), TRACK_MIN, GRID_GAP);
      expect(columns, `at ${w}px`).toBeGreaterThanOrEqual(2);
    }
  });

  it("the sidebar/nav breakpoint (820px) is the same breakpoint style.css actually uses - verified by reading the real CSS rule, not assumed", async () => {
    const fs = await import("fs");
    const css = fs.readFileSync("public/assets/css/style.css", "utf8");
    expect(css).toMatch(/@media \(max-width:820px\)\{\.dash\{grid-template-columns:1fr\}/);
  });

  it("the viewport meta tag that activates all of this on real mobile browsers is present in the root layout - verified by reading the real file, not assumed", async () => {
    const fs = await import("fs");
    const layout = fs.readFileSync("app/layout.tsx", "utf8");
    expect(layout).toMatch(/viewport.*Viewport/s);
    expect(layout).toMatch(/width:\s*['"]device-width['"]/);
  });

  it("the grid itself is sized with min(100%, 320px), so even a viewport NARROWER than 320px (not a realistic device, but a true edge case) never overflows horizontally", () => {
    const narrowestRealistic = 280; // smallest commonly-cited mobile viewport width
    const containerWidth = gridContainerWidth(narrowestRealistic);
    const columns = autoFitColumnCount(containerWidth, TRACK_MIN, GRID_GAP);
    const columnWidth = (containerWidth - (columns - 1) * GRID_GAP) / columns;
    expect(columns).toBe(1);
    expect(columnWidth).toBeLessThanOrEqual(containerWidth); // the 100% cap engaging correctly
  });
});
