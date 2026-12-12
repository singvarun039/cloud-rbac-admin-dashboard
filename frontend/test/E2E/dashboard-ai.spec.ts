import { expect, test, type Page } from '@playwright/test';
import { json, jsonError, stubAdminSession } from './support/stubs';

const INSIGHTS = {
  ok: true,
  data: {
    windowDays: 14,
    answer:
      'Summary: Login activity spiked on Apr 11.\n' +
      'Anomalies:\n- 4 failed logins from one account\n' +
      'Recommendations:\n- Enable lockout after repeated failures\n- Review VIEWER grants',
    sources: [{ key: 'audit', label: 'Audit logs', description: 'Last 14 days of audit events' }],
    analytics: {
      totalEvents: 37,
      totalFailures: 4,
      peakDay: { date: '2026-04-11', count: 20 },
      latestDay: { date: '2026-04-11', count: 20 },
      topActions: [
        { action: 'LOGIN_SUCCESS', count: 25 },
        { action: 'LOGIN_FAILED', count: 4 },
      ],
      topActors: [{ actor: 'rbac_admin@rbac.local', count: 25 }],
      recentFailures: [],
    },
  },
  requestId: 'req-audit-insights',
};

async function signIn(page: Page) {
  await page.goto('/login');
  await page.getByLabel('Email').fill('rbac_admin@rbac.local');
  await page.getByLabel('Password').fill('rbac@1234');
  await page.getByRole('button', { name: 'Login' }).click();
  await expect(page).toHaveURL(/\/$/);
}

// The card is the closest ancestor that holds both the card title and the given content.
function card(page: Page, title: string) {
  return page
    .locator('div')
    .filter({ has: page.getByText(title, { exact: true }) })
    .filter({ has: page.locator('.section-label') })
    .last();
}

test('admin can ask the AI assistant a question and clear the answer', async ({ page }) => {
  const prompts: string[] = [];

  await stubAdminSession(page);
  await page.route('**/api/ai/assistant', (route) => {
    prompts.push((route.request().postDataJSON() as { prompt: string }).prompt);
    return json(route, {
      ok: true,
      data: {
        answer: 'Access health looks good.\nTwo roles share most of their permissions.',
        model: 'test-model',
        sources: [
          { key: 'kpis', label: 'Dashboard KPIs', description: 'User, role and project totals' },
        ],
      },
      requestId: 'req-assistant',
    });
  });

  await signIn(page);
  const assistant = card(page, 'RBAC AI Assistant');
  await expect(assistant).toContainText('No answer yet.');

  await assistant.getByRole('textbox').fill('  Are any roles too broad?  ');
  await assistant.getByRole('button', { name: 'Ask assistant' }).click();

  await expect(assistant).toContainText('Two roles share most of their permissions.');
  await expect(assistant.getByText('Dashboard KPIs', { exact: true })).toBeVisible();
  expect(prompts).toEqual(['Are any roles too broad?']);

  // A starter prompt fills the textbox and is sent straight away.
  const starter = 'Summarize what this dashboard says about access health.';
  await assistant.getByRole('button', { name: starter }).click();
  await expect(assistant.getByRole('textbox')).toHaveValue(starter);
  await expect.poll(() => prompts).toEqual(['Are any roles too broad?', starter]);

  await assistant.getByRole('button', { name: 'Clear' }).click();
  await expect(assistant.getByRole('textbox')).toHaveValue('');
  await expect(assistant).toContainText('No answer yet.');
  await expect(assistant).toContainText('No source metadata.');
});

test('assistant rejects a too-short question and shows backend errors', async ({ page }) => {
  let requests = 0;

  await stubAdminSession(page);
  await page.route('**/api/ai/assistant', (route) => {
    requests += 1;
    return jsonError(route, 429, 'RATE_LIMITED', 'Too many AI requests. Try again later.');
  });

  await signIn(page);
  const assistant = card(page, 'RBAC AI Assistant');

  await assistant.getByRole('textbox').fill('hi');
  await assistant.getByRole('button', { name: 'Ask assistant' }).click();
  await expect(assistant).toContainText('Ask a slightly longer question');
  expect(requests).toBe(0);

  await assistant.getByRole('textbox').fill('Which users have admin access?');
  await assistant.getByRole('button', { name: 'Ask assistant' }).click();

  const alert = assistant.getByRole('alert').filter({ hasText: 'Assistant unavailable' });
  await expect(alert).toContainText('Too many AI requests. Try again later.');
  await expect(assistant.getByRole('button', { name: 'Ask assistant' })).toBeEnabled();
  expect(requests).toBe(1);
});

test('audit insights card shows the parsed AI review and recovers from a failed refresh', async ({
  page,
}) => {
  let failNext = false;
  const windows: string[] = [];

  await stubAdminSession(page);
  // Registered after the session stubs, so it takes precedence over their default insights.
  await page.route('**/api/ai/audit-insights**', (route) => {
    windows.push(new URL(route.request().url()).searchParams.get('windowDays') ?? '');
    if (failNext) {
      return jsonError(route, 503, 'AI_UNAVAILABLE', 'AI provider is not configured.');
    }
    return json(route, INSIGHTS);
  });

  await signIn(page);
  const insights = card(page, 'Audit anomaly insights');

  await expect(insights).toContainText('Login activity spiked on Apr 11.');
  await expect(insights.getByText('4 failed logins from one account')).toBeVisible();
  await expect(insights.getByText('Enable lockout after repeated failures')).toBeVisible();
  await expect(insights.getByText('Review VIEWER grants')).toBeVisible();
  await expect(insights.getByText('LOGIN_FAILED: 4')).toBeVisible();
  await expect(insights.getByText('Audit logs', { exact: true })).toBeVisible();
  await expect(insights.getByText('Total events').locator('..')).toContainText('37');
  await expect(insights.getByText('Failures', { exact: true }).locator('..')).toContainText('4');
  expect(windows[0]).toBe('14');

  failNext = true;
  await insights.getByRole('button', { name: 'Refresh' }).click();

  const alert = insights.getByRole('alert').filter({ hasText: 'Insights unavailable' });
  await expect(alert).toContainText('AI provider is not configured.');
  // The last good review stays on screen while the error is shown.
  await expect(insights).toContainText('Login activity spiked on Apr 11.');

  failNext = false;
  await insights.getByRole('button', { name: 'Refresh' }).click();
  await expect(alert).toHaveCount(0);
});
