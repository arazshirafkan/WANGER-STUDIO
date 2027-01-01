import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { nav } from './util.ts';

test('no serious accessibility violations in any workspace', async ({ page }) => {
  await page.goto('/'); await page.getByRole('button', { name: 'Open the demo' }).click(); await expect(page.locator('[data-clip]').first()).toBeVisible();
  const bad: string[] = [];
  for (const v of ['studio', 'projects', 'recordings', 'vocal', 'guitar', 'beat', 'effects', 'mixing', 'mastering', 'assistant', 'sounds', 'collab', 'exports', 'tutorials', 'settings', 'dashboard']) {
    await nav(page, v); await page.waitForTimeout(100);
    const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
    for (const x of r.violations) if (x.impact === 'serious' || x.impact === 'critical') bad.push(`${v}: ${x.id} ×${x.nodes.length} ${x.nodes[0].html.slice(0, 160)} ${x.nodes[0].any[0]?.message.slice(0, 160) ?? ''}`);
  }
  expect(bad).toEqual([]);
});
