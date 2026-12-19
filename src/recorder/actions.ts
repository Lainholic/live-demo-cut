import type { Page } from "playwright";
import type { DemoAction } from "../schema/scenario.js";

const CURSOR_OVERLAY_SCRIPT = `
(() => {
  if (window.__ldcCursorInstalled) return;
  window.__ldcCursorInstalled = true;

  const cursor = document.createElement("div");
  cursor.id = "__ldc_cursor";
  Object.assign(cursor.style, {
    position: "fixed",
    left: "-40px",
    top: "-40px",
    width: "22px",
    height: "22px",
    borderRadius: "50%",
    background: "rgba(37, 99, 235, 0.25)",
    border: "2.5px solid #2563eb",
    boxShadow: "0 0 0 3px rgba(255,255,255,0.8)",
    pointerEvents: "none",
    zIndex: "2147483647",
    transform: "translate(-50%, -50%)",
    transition: "left 140ms ease-out, top 140ms ease-out, transform 120ms ease",
  });
  document.documentElement.appendChild(cursor);

  window.__ldcMoveCursor = (x, y) => {
    cursor.style.left = x + "px";
    cursor.style.top = y + "px";
  };

  window.__ldcPulseClick = (x, y) => {
    cursor.style.left = x + "px";
    cursor.style.top = y + "px";
    const ripple = document.createElement("div");
    Object.assign(ripple.style, {
      position: "fixed",
      left: x + "px",
      top: y + "px",
      width: "16px",
      height: "16px",
      borderRadius: "50%",
      border: "3px solid #2563eb",
      pointerEvents: "none",
      zIndex: "2147483646",
      transform: "translate(-50%, -50%) scale(1)",
      opacity: "0.95",
      transition: "transform 380ms ease-out, opacity 380ms ease-out",
    });
    document.documentElement.appendChild(ripple);
    requestAnimationFrame(() => {
      ripple.style.transform = "translate(-50%, -50%) scale(3.2)";
      ripple.style.opacity = "0";
    });
    setTimeout(() => ripple.remove(), 420);
  };
})();
`;

export async function ensureCursorOverlay(
  page: Page,
  enabled: boolean
): Promise<void> {
  if (!enabled) return;
  await page.evaluate(CURSOR_OVERLAY_SCRIPT).catch(() => {});
}

async function moveCursorToLocator(
  page: Page,
  selector: string,
  highlight: boolean,
  pulse: boolean
): Promise<void> {
  const locator = page.locator(selector).first();
  await locator.waitFor({ state: "visible", timeout: 15000 });
  const box = await locator.boundingBox();
  if (!box) return;
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;

  await page.mouse.move(cx, cy, { steps: 10 });
  if (highlight) {
    await ensureCursorOverlay(page, true);
    await page
      .evaluate(
        ({ x, y, doPulse }) => {
          const w = window as unknown as {
            __ldcMoveCursor?: (x: number, y: number) => void;
            __ldcPulseClick?: (x: number, y: number) => void;
          };
          w.__ldcMoveCursor?.(x, y);
          if (doPulse) w.__ldcPulseClick?.(x, y);
        },
        { x: cx, y: cy, doPulse: pulse }
      )
      .catch(() => {});
  }
}

export async function runDemoActions(
  page: Page,
  baseUrl: string,
  actions: DemoAction[],
  cursorHighlight: boolean
): Promise<void> {
  for (const action of actions) {
    switch (action.type) {
      case "goto": {
        const target = new URL(action.url, baseUrl).toString();
        const res = await page.goto(target, { waitUntil: "load" });
        if (res && res.status() >= 400) {
          throw new Error(`Navigation to ${target} failed with HTTP ${res.status()}`);
        }
        await page.waitForTimeout(150);
        await ensureCursorOverlay(page, cursorHighlight);
        break;
      }
      case "click": {
        await moveCursorToLocator(page, action.selector, cursorHighlight, true);
        if (action.delayMs) {
          await page.waitForTimeout(action.delayMs);
        }
        await page.locator(action.selector).first().click();
        await page.waitForTimeout(180);
        break;
      }
      case "fill": {
        await moveCursorToLocator(page, action.selector, cursorHighlight, true);
        await page.locator(action.selector).first().click();
        await page.locator(action.selector).first().fill(action.value);
        if (action.delayMs) {
          await page.waitForTimeout(action.delayMs);
        }
        break;
      }
      case "hover": {
        await moveCursorToLocator(page, action.selector, cursorHighlight, false);
        await page.locator(action.selector).first().hover();
        await page.waitForTimeout(200);
        break;
      }
      case "scroll": {
        await page.mouse.wheel(action.x, action.y);
        await page.waitForTimeout(250);
        break;
      }
      case "wait": {
        await page.waitForTimeout(action.ms);
        break;
      }
      case "assertVisible": {
        await page
          .locator(action.selector)
          .first()
          .waitFor({ state: "visible", timeout: action.timeoutMs ?? 10000 });
        break;
      }
    }
  }
}
