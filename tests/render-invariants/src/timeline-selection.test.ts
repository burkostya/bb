import type { Locator, Page } from "playwright-core";
import { describe, expect, it } from "vitest";
import { sendTextMessage } from "../../integration/helpers/api.js";
import { waitForThreadStatus } from "../../integration/helpers/assertions.js";
import { useRenderFixture } from "./test-fixture.js";

async function dragQuote(page: Page, paragraph: Locator, quote: string) {
  await paragraph.scrollIntoViewIfNeeded();
  const { start, end } = await paragraph.evaluate((element, text) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const offset = node.textContent?.indexOf(text) ?? -1;
      if (offset < 0) continue;
      const point = (index: number) => {
        const range = document.createRange();
        range.setStart(node, index);
        range.collapse(true);
        const rect = range.getBoundingClientRect();
        return { x: rect.x, y: rect.y + rect.height / 2 };
      };
      return { start: point(offset), end: point(offset + text.length) };
    }
    throw new Error(`Could not locate quote: ${text}`);
  }, quote);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: 12 });
  expect(await page.evaluate(() => getSelection()?.toString())).toBe(quote);
  await page.mouse.up();
  return start.y;
}

const highlightText = (page: Page) =>
  page.evaluate(() =>
    Array.from(CSS.highlights.get("bb-selection-question") ?? [], (range) =>
      String(range),
    ).join(""),
  );

describe("timeline selection in Chromium", () => {
  const context = useRenderFixture();

  it("moves an open question to the next drag and adds only the new quote to the draft", async () => {
    const { harness, pushTargetThreadId: threadId } = context.fixture;
    const first = "First quoted phrase";
    const second = "Second quoted phrase";
    await sendTextMessage(harness.api, threadId, {
      text: `Begin here: ${first} ends here.\n\nSome space between the choices.\n\nNow select: ${second} ends here.`,
    });
    await waitForThreadStatus(harness.api, threadId, "idle", 30_000);

    await context.inThread(threadId, async ({ page }) => {
      await page
        .context()
        .grantPermissions(["clipboard-read", "clipboard-write"]);
      const prose = page.locator("[data-sidebar-swipe-selectable] p");
      const menu = page.getByRole("region", { name: "Selection question" });
      const question = menu.getByRole("textbox", {
        name: "Ask about selection",
      });
      const firstY = await dragQuote(
        page,
        prose.filter({ hasText: first }).last(),
        first,
      );
      await expect.poll(() => highlightText(page)).toBe(first);
      await expect
        .poll(() => question.evaluate((el) => document.activeElement === el))
        .toBe(true);
      const firstMenuY = (await menu.boundingBox())?.y ?? 0;

      const secondY = await dragQuote(
        page,
        prose.filter({ hasText: second }).last(),
        second,
      );
      await expect.poll(() => highlightText(page)).toBe(second);
      await expect
        .poll(() => question.evaluate((el) => document.activeElement === el))
        .toBe(true);
      await expect
        .poll(async () => (await menu.boundingBox())?.y ?? 0)
        .toBeGreaterThan(firstMenuY + (secondY - firstY) / 2);
      expect(
        await menu.getByRole("button", { name: "Add to chat" }).count(),
      ).toBe(0);

      await page.keyboard.press("ControlOrMeta+C");
      await expect
        .poll(() => page.evaluate(() => navigator.clipboard.readText()))
        .toBe(second);

      const text = "Why is this important?";
      await page.keyboard.type(text);
      expect(await question.inputValue()).toBe(text);
      await page.keyboard.press("ControlOrMeta+A");
      await page.keyboard.press("ControlOrMeta+C");
      await expect
        .poll(() => page.evaluate(() => navigator.clipboard.readText()))
        .toBe(text);
      await page.keyboard.press("Control+Enter");
      const draft = page.locator("#thread-detail-follow-up-composer");
      await expect.poll(() => draft.innerText()).toContain(text);
      expect(await draft.innerText()).toContain(second);
      expect(await draft.innerText()).not.toContain(first);
    });
  });
});
