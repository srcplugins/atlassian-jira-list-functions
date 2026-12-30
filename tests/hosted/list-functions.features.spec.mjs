// Hosted journeys for List Functions. They run the actions the way customers do, in a global
// Automation flow on the acceptance site: an incoming webhook whose payload fills each action's
// inputs through smart values, Sort list → Filter list → Pick item chained through their output
// smart values, with native Log actions and a For each branch reading the outputs. The run's
// outcome is read from the flow's Audit log. Nothing in Jira is read or changed.
//
// Each run creates its own flows through Automation's REST API as the API account and deletes
// them afterwards. They are marked by name and description; before creating, the suite deletes
// any marked flow an earlier run left behind, and a create whose answer was lost is found by its
// exact name, never sent again.
import { randomBytes, randomUUID } from 'node:crypto';
import {
  test,
  expect,
  site,
  installation,
  tokenRequest,
} from '@srcplugins/atlassian-forge-test-framework/jira';

const prefix = 'srcplugins acceptance: list-functions ';
const marker = 'srcplugins acceptance fixture for List Functions (list-functions); disposable.';

/** @type {import('@playwright/test').APIRequestContext} */
let api;
let cloudId = '';
let accountId = '';
let webhookBase = '';
/** @type {{ uuid: string, token: string } | undefined} */
let flow;

const automation = () => `https://api.atlassian.com/automation/public/jira/${cloudId}/rest/v1`;
const internal = () =>
  `${site()}/gateway/api/automation/internal-api/jira/${cloudId}/pro/rest/GLOBAL`;

/** Automation's public REST API as the API account; fails on any status but 2xx. */
async function call(path, method = 'GET', data) {
  const response = await api.fetch(`${automation()}${path}`, {
    method,
    ...(data === undefined ? {} : { data }),
    timeout: 30_000,
    maxRedirects: 0,
  });
  const text = await response.text();
  if (!response.ok())
    throw Error(`${method} ${path}: HTTP ${response.status()} ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}

/** Every flow on the site whose name starts with `name` (exactly `name` with `exact`). */
async function flowsNamed(name, exact = false) {
  const found = [];
  // The summary is paged; the next page's cursor goes in the request body.
  for (let cursor = null, n = 0; ; n++) {
    if (n === 100) throw Error('More than 100 pages of flows; not looking further');
    const { data, links } = await call('/rule/summary', 'POST', {
      limit: 100,
      ...(cursor ? { cursor } : {}),
    });
    found.push(...data.filter((r) => (exact ? r.name === name : r.name.startsWith(name))));
    cursor = links?.next
      ? new URLSearchParams(links.next.replace(/^.*\?/, '')).get('cursor')
      : null;
    if (!cursor) break;
  }
  return found;
}

/** Deletes a flow after checking, read-only, that it carries this suite's marker. */
async function remove(uuid) {
  const { rule } = await call(`/rule/${uuid}`);
  if (!rule.name.startsWith(prefix) || rule.description !== marker)
    throw Error(`Flow ${uuid} isn't marked as this suite's; not deleting it`);
  if (rule.state !== 'DISABLED') await call(`/rule/${uuid}/state`, 'PUT', { value: 'DISABLED' });
  await call(`/rule/${uuid}`, 'DELETE', {});
}

/** A step of one of this app's actions, as the flow builder saves it. */
function appStep(key, params, connectionId) {
  const { appId, environmentId } = installation('list-functions');
  const ari = `ari:cloud:ecosystem::extension/${appId.replace(/^.*app\//, '')}/${environmentId}/static/${key}`;
  return {
    component: 'ACTION',
    schemaVersion: 1,
    type: `integration:${ari}`,
    value: { id: ari, extensionId: { value: `integration:${ari}` }, actionType: ari, params },
    connectionId,
    conditions: [],
    children: [],
  };
}
const log = (message) => ({
  component: 'ACTION',
  schemaVersion: 1,
  type: 'codebarrel.action.log',
  value: message,
  conditions: [],
  children: [],
});

/** Creates a marked, enabled global flow with an incoming webhook trigger. */
async function createFlow(name, steps) {
  const connectionId = randomUUID();
  const token = randomBytes(24).toString('hex');
  const { appId } = installation('list-functions');
  const full = `${prefix}${name}`;
  const body = {
    rule: {
      name: full,
      description: marker,
      actor: { type: 'ACCOUNT_ID', actor: accountId },
      authorAccountId: accountId,
      state: 'ENABLED',
      canOtherRuleTrigger: false,
      notifyOnError: 'NEVER',
      trigger: {
        component: 'TRIGGER',
        schemaVersion: 1,
        type: 'jira.incoming.webhook',
        value: { webhookToken: token, searchOrProvide: 'none', jql: null },
        conditions: [],
      },
      components: steps(connectionId),
      ruleScopeARIs: [`ari:cloud:jira::site/${cloudId}`],
      labels: [],
      writeAccessType: 'OWNER_ONLY',
      collaborators: [],
    },
    connections: [
      {
        id: connectionId,
        accountId,
        connectionTargetKey: `integration::app::${appId.replace(/^.*app\//, '')}`,
        targetConfigJson: '',
        authType: 'ASAP',
      },
    ],
  };
  try {
    const created = await call('/rule', 'POST', body);
    return { uuid: created.ruleUuid ?? created.uuid, token };
  } catch (error) {
    // The answer may be lost after Automation saved the flow: find it by its exact name, delete
    // it, and fail this run rather than create it again.
    for (const leftover of await flowsNamed(full, true)) await remove(leftover.uuid);
    throw error;
  }
}

// The acceptance flow. Pick item reads the filtered list through a JSON template, so objects
// keep their attributes from step to step.
const objects = (output) => `[{{#${output}}}{{json}}{{^last}},{{/}}{{/}}]`;
const acceptanceSteps = (connection) => [
  log('LF0 {{webhookData.tag}}'),
  appStep(
    'sort-list',
    {
      list: '{{webhookData.list}}',
      sortBy: '{{webhookData.sortBy}}',
      compareAs: '{{webhookData.compareAs}}',
      order: '{{webhookData.order}}',
    },
    connection,
  ),
  appStep(
    'filter-list',
    {
      list: objects('fetchedListSortedList'),
      attribute: '{{webhookData.attribute}}',
      operator: '{{webhookData.operator}}',
      value: '{{webhookData.value}}',
      compareAs: '{{webhookData.filterCompare}}',
    },
    connection,
  ),
  log(
    'LF1 sorted={{fetchedListSortedList.value.asJsonStringArray}} size={{fetchedListSortedList.size}} filtered={{fetchedListFilteredList.value.asJsonStringArray}} indexes={{fetchedListFilteredList.index.join(",")}}',
  ),
  {
    component: 'BRANCH',
    schemaVersion: 1,
    type: 'jira.smart.values.branch',
    value: {
      id: '_customsmartvalue_id_1',
      name: { type: 'FREE', value: 'item' },
      type: 'SMART',
      query: { type: 'SMART', value: '{{fetchedListFilteredList}}' },
      lazy: false,
    },
    conditions: [],
    children: [log('LF item {{item.value}}')],
  },
  appStep(
    'pick-item',
    {
      list: objects('fetchedListFilteredList'),
      position: '{{webhookData.position}}',
      order: '{{webhookData.pickOrder}}',
      sortBy: '{{webhookData.pickBy}}',
      compareAs: '{{webhookData.pickCompare}}',
    },
    connection,
  ),
  log(
    'LF2 picked={{fetchedListPicked.value}} index={{fetchedListPicked.index}} json={{fetchedListPicked.json}}',
  ),
];

/**
 * Sends one payload to the acceptance flow and returns that run's Audit log entry: its category
 * and, step by step, the step's name and the text of its messages.
 */
async function runFlow(payload) {
  if (!flow) throw Error('No acceptance flow');
  const tag = randomUUID();
  const response = await api.post(`${webhookBase}${flow.uuid}`, {
    headers: { 'X-Automation-Webhook-Token': flow.token, 'Content-Type': 'application/json' },
    data: {
      sortBy: '',
      compareAs: '',
      order: '',
      attribute: '',
      operator: 'isNotEmpty',
      value: '',
      filterCompare: '',
      position: 'first',
      pickOrder: '',
      pickBy: '',
      pickCompare: '',
      ...payload,
      tag,
    },
    timeout: 60_000,
  });
  expect(response.status()).toBe(200);
  /** @type {{ category: string, steps: { name: string, text: string[], stopped: boolean }[] } | undefined} */
  let found;
  const seen = new Set();
  await expect
    .poll(
      async () => {
        const list = await api.post(`${internal()}/rule/${flow?.uuid}/auditlog`, { data: {} });
        expect(list.ok()).toBe(true);
        for (const item of (await list.json()).items.items) {
          if (seen.has(item.executionUuid) || item.category === 'CONFIG_CHANGE') continue;
          const detail = await api.get(
            `${internal()}/auditlog/item/${item.executionUuid}?startTime=${item.startTime}`,
          );
          if (!detail.ok()) continue;
          const body = await detail.json();
          const steps = body.content.componentLogs.map((c) => ({
            name: String(c.nameKey),
            // Log actions and errors write into the step's changes; some messages also show
            // as the result's display messages.
            text: [
              ...(c.changes ?? []).map((change) => change.payload ?? {}),
              ...(c.executionResult.displayMessages ?? []),
            ].flatMap((m) =>
              typeof m === 'string' ? [m] : (m.appendParameters ?? []).map(String),
            ),
            stopped: c.executionResult.continuation === 'STOP_RULE',
          }));
          // A run still in progress has no category yet; look again on the next poll.
          if (!item.category || item.category === 'IN_PROGRESS') continue;
          seen.add(item.executionUuid);
          if (steps.some((s) => s.text.includes(`LF0 ${tag}`)))
            found = { category: item.category, steps };
        }
        return Boolean(found);
      },
      { timeout: 120_000, intervals: [3000] },
    )
    .toBe(true);
  if (!found) throw Error('No Audit log entry for the run');
  return found;
}

/** The text a Log action wrote, without its label. */
const logged = (run, label) =>
  run.steps
    .flatMap((s) => s.text)
    .filter((t) => t.startsWith(`${label} `))
    .map((t) => t.slice(label.length + 1));

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  api = await tokenRequest();
  cloudId = (await (await api.get(`${site()}/_edge/tenant_info`)).json()).cloudId;
  accountId = (await (await api.get(`${site()}/rest/api/3/myself`)).json()).accountId;
  const context = await api.get(`${internal()}/pagecontext`);
  expect(context.ok()).toBe(true);
  webhookBase = String(
    (await context.json()).tenantPageContext?.incomingWebhookBaseUrl ?? '',
  ).replace(/\/?$/, '/');
  expect(webhookBase).toMatch(
    /^https:\/\/api-private\.atlassian\.com\/automation\/webhooks\/jira\/a\/[\w-]+\/$/,
  );
  for (const leftover of await flowsNamed(prefix)) await remove(leftover.uuid);
  flow = await createFlow(`run ${randomUUID().slice(0, 8)}`, acceptanceSteps);
});

test.afterAll(async () => {
  try {
    if (flow) await remove(flow.uuid);
  } finally {
    await api?.dispose();
  }
});

const workItems = [
  { key: 'A-1', rank: 2, due: '2026-12-01' },
  { key: 'A-2', rank: 10 },
  { key: 'A-3', rank: 1, due: '2026-11-23T06:31:08.3+0000' },
  { key: 'A-4', rank: 3, due: '2027-01-02' },
];

test('LF-01 to LF-03: Sort list, Filter list and Pick item chain through their outputs', async () => {
  test.setTimeout(240_000);
  const run = await runFlow({
    list: JSON.stringify(workItems),
    sortBy: 'rank',
    compareAs: 'number',
    order: 'descending',
    attribute: 'due',
    operator: 'isNotEmpty',
    filterCompare: 'date',
    position: 'last',
    pickOrder: 'ascending',
    pickBy: 'due',
    pickCompare: 'date',
  });
  expect(run.category).toBe('SUCCESS');
  // LF-01: by rank, highest first: A-2 (10), A-4 (3), A-1 (2), A-3 (1).
  // LF-02: of those, the ones with a due date, in that order, at their positions in the sorted
  // list (A-2, at 0, has none).
  expect(logged(run, 'LF1')).toEqual([
    'sorted=["10","3","2","1"] size=4 filtered=["2027-01-02","2026-12-01","2026-11-23T06:31:08.3+0000"] indexes=1,2,3',
  ]);
  // LF-02: For each runs once per kept item (in no fixed order, as for native branches).
  expect(logged(run, 'LF item').sort()).toEqual(
    ['2026-11-23T06:31:08.3+0000', '2026-12-01', '2027-01-02'].sort(),
  );
  // LF-03: sorted by due date, earliest first (A-3, A-1, A-4), the last is A-4, at position 0
  // of the filtered list it was given.
  expect(logged(run, 'LF2')).toEqual([
    'picked=2027-01-02 index=0 json={"key":"A-4","rank":3,"due":"2027-01-02"}',
  ]);
});

test("LF-04: a plain list in Automation's own rendering sorts naturally, filters and picks", async () => {
  test.setTimeout(240_000);
  // A JSON array in the payload: {{webhookData.list}} renders it as Automation renders any list,
  // "PLS-10, PLS-9, PLS-100, QA-1, " (measured), and its empty last item stays an empty item.
  const run = await runFlow({
    list: ['PLS-10', 'PLS-9', 'PLS-100', 'QA-1', ''],
    compareAs: 'natural',
    operator: 'startsWith',
    value: 'PLS-',
    filterCompare: 'text',
    position: '2',
  });
  expect(run.category).toBe('SUCCESS');
  expect(logged(run, 'LF1')).toEqual([
    'sorted=["PLS-9","PLS-10","PLS-100","QA-1",""] size=5 filtered=["PLS-9","PLS-10","PLS-100"] indexes=0,1,2',
  ]);
  expect(logged(run, 'LF2')).toEqual(['picked=PLS-10 index=1 json="PLS-10"']);
});

test("LF-05: a value the action can't compare stops the flow with the app's message", async () => {
  test.setTimeout(240_000);
  const run = await runFlow({ list: '["1","ten"]', compareAs: 'number' });
  expect(run.category).not.toBe('SUCCESS');
  const sort = run.steps.find((s) => s.name === 'Sort list');
  expect(sort).toMatchObject({ text: ['Item 2\'s value "ten" isn\'t a number.'], stopped: true });
  expect(logged(run, 'LF1')).toEqual([]);
  expect(logged(run, 'LF2')).toEqual([]);
});

test('LF-07: Sort and Filter pass an empty list on; Pick item stops on it and on an empty position', async () => {
  test.setTimeout(300_000);
  const empty = await runFlow({ list: '["a","b"]', operator: 'equals', value: 'zzz' });
  expect(empty.category).not.toBe('SUCCESS');
  expect(logged(empty, 'LF1')).toHaveLength(1);
  expect(logged(empty, 'LF1')[0]).toMatch(/^sorted=\["a","b"\] size=2 filtered=/);
  expect(logged(empty, 'LF item')).toEqual([]);
  expect(empty.steps.find((s) => s.name === 'Pick item')).toMatchObject({
    text: ['The list is empty, so there is no item to pick.'],
    stopped: true,
  });
  expect(logged(empty, 'LF2')).toEqual([]);
  // A Position smart value that renders empty stops the flow rather than picking the first.
  const noPosition = await runFlow({ list: '["a","b"]', position: '' });
  expect(noPosition.category).not.toBe('SUCCESS');
  expect(noPosition.steps.find((s) => s.name === 'Pick item')).toMatchObject({
    text: ['Enter the position: first, last or a whole number from 1.'],
    stopped: true,
  });
  expect(logged(noPosition, 'LF2')).toEqual([]);
});

test('LF-06: the Sort list form shows the saved inputs, and changes to a select and a text field save with the flow', async ({
  page,
}) => {
  test.setTimeout(300_000);
  const form = await createFlow(`form ${randomUUID().slice(0, 8)}`, (connection) => [
    appStep(
      'sort-list',
      { list: '{{webhookData.list}}', sortBy: 'rank', compareAs: 'number', order: 'ascending' },
      connection,
    ),
  ]);
  try {
    await page.goto(`${site()}/jira/settings/automation#/rule/${form.uuid}`);
    await page.getByRole('button', { name: 'Edit', exact: true }).click({ timeout: 60_000 });
    await page
      .getByRole('button', { name: /Sort list/ })
      .first()
      .click();
    const labels = page.locator('label');
    await expect(labels.filter({ hasText: 'Compare as' })).toBeVisible({ timeout: 60_000 });
    await expect(page.getByText('Number', { exact: true })).toBeVisible();
    await expect(page.getByText('Ascending', { exact: true })).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'List' })).toHaveValue('{{webhookData.list}}');
    await page.getByLabel('Order').click();
    await page.getByText('Descending', { exact: true }).click();
    await page.getByRole('textbox', { name: 'Sort by (optional)' }).fill('due');
    await page.getByRole('button', { name: 'Update flow' }).click();
    await expect(page.getByText('Flow updated')).toBeVisible({ timeout: 60_000 });
    const { rule } = await call(`/rule/${form.uuid}`);
    expect(rule.components[0].value.params).toEqual({
      list: '{{webhookData.list}}',
      sortBy: 'due',
      compareAs: 'number',
      order: 'descending',
    });
  } finally {
    await remove(form.uuid);
  }
});
