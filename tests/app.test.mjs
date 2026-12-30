// The real UI Kit resources (src/sort-config.tsx, filter-config.tsx and pick-config.tsx, which
// share src/form.ts) through the real @forge/react reconciler against a fake host bridge: what
// each action's form shows and sends to Automation.
import './support/typescript-loader.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { deferred, mount, tick } from './support/ui-render.mjs';

const configContext = (inputs, errors, environmentType = 'DEVELOPMENT', license) => ({
  locale: 'en_GB',
  timezone: 'UTC',
  environmentType,
  ...(license ? { license } : {}),
  extension: {
    type: 'action',
    ...(inputs ? { data: { inputs } } : {}),
    ...(errors ? { errors: { invalidInputs: errors } } : {}),
  },
});
const errorText = (ui) => ui.all('ErrorMessage').map((m) => ui.textOf(m));
const labels = (ui) => ui.all('Label').map((l) => ui.textOf(l));
const submits = (ui) => ui.hostCalls.filter((c) => c.cmd === 'submit').map((c) => c.data);
const select = (ui, id) =>
  ui.all('Select').find((s) => String(s.props.inputId).endsWith(`-${id}`)) ??
  assert.fail(`no select ${id}`);
const choose = async (ui, id, value) => {
  select(ui, id).props.onChange({ label: value, value });
  await tick();
};

test('each form shows its fields in order, and a new action saves its defaults', async () => {
  const expected = {
    'sort-config.tsx': [
      ['List', 'Sort by (optional)', 'Compare as', 'Order'],
      { compareAs: 'text', order: 'ascending' },
    ],
    'filter-config.tsx': [
      ['List', 'Attribute (optional)', 'Keep items whose value', 'Value', 'Compare as'],
      { operator: 'equals', compareAs: 'text' },
    ],
    'pick-config.tsx': [
      ['List', 'Position', 'Sort first', 'Sort by (optional)', 'Compare as'],
      { position: 'first', order: 'none', compareAs: 'text' },
    ],
  };
  for (const [file, [fields, defaults]] of Object.entries(expected)) {
    const ui = await mount(file, { productContext: configContext() });
    assert.deepEqual(labels(ui), fields, file);
    assert.deepEqual(submits(ui), [defaults], file);
  }
});

test('every change sends all inputs, keyed by the manifest names', async () => {
  const ui = await mount('filter-config.tsx', { productContext: configContext() });
  await ui.type('list', '{{webhookData.items.asJsonStringArray}}');
  await choose(ui, 'operator', 'greaterThan');
  await ui.type('attribute', 'points');
  await ui.type('value', '5');
  await choose(ui, 'compareAs', 'number');
  assert.deepEqual(submits(ui).at(-1), {
    list: '{{webhookData.items.asJsonStringArray}}',
    attribute: 'points',
    operator: 'greaterThan',
    value: '5',
    compareAs: 'number',
  });
});

test('a saved action shows its inputs and sends nothing until changed', async () => {
  const saved = { list: '{{a}}', sortBy: 'rank', compareAs: 'date', order: 'descending' };
  const ui = await mount('sort-config.tsx', { productContext: configContext(saved) });
  assert.deepEqual(submits(ui), []);
  assert.equal(select(ui, 'compareAs').props.defaultValue.value, 'date');
  assert.equal(select(ui, 'order').props.defaultValue.value, 'descending');
  assert.deepEqual(
    Object.fromEntries(ui.all('Textfield').map((f) => [f.props.name, f.props.defaultValue])),
    { list: '{{a}}', sortBy: 'rank' },
  );
  await ui.type('sortBy', '');
  assert.deepEqual(submits(ui), [{ ...saved, sortBy: '' }]);
});

test('required fields say so, and clearing one shows that it is needed', async () => {
  const ui = await mount('pick-config.tsx', {
    productContext: configContext({
      list: 'a',
      position: 'last',
      order: 'none',
      compareAs: 'text',
    }),
  });
  assert.deepEqual(
    Object.fromEntries(ui.all('Textfield').map((f) => [f.props.name, Boolean(f.props.isRequired)])),
    { list: true, position: true, sortBy: false },
  );
  assert.deepEqual(errorText(ui), []);
  await ui.type('position', ' ');
  await ui.type('list', '');
  assert.deepEqual(errorText(ui), ['Enter the list.', 'Enter the position.']);
});

test("Automation's invalid inputs show under their fields until edited", async () => {
  const ui = await mount('sort-config.tsx', {
    productContext: configContext(
      { compareAs: 'text', order: 'ascending' },
      { list: { message: 'list is required' } },
    ),
  });
  assert.deepEqual(errorText(ui), ['list is required']);
  await ui.type('list', 'a, b');
  assert.deepEqual(errorText(ui), []);
});

test('a saved select value the form does not offer shows as missing, not hidden', async () => {
  const ui = await mount('filter-config.tsx', {
    productContext: configContext({ list: 'a', operator: 'like', compareAs: 'text' }),
  });
  assert.equal(select(ui, 'operator').props.defaultValue, undefined);
  assert.equal(select(ui, 'operator').props.isInvalid, true);
  assert.deepEqual(errorText(ui), ['Choose a condition.']);
  await choose(ui, 'operator', 'contains');
  assert.deepEqual(errorText(ui), []);
  assert.equal(submits(ui).at(-1).operator, 'contains');
});

test('a change Automation did not save says so, and the next saved one clears it', async () => {
  let fail = true;
  const ui = await mount('sort-config.tsx', {
    productContext: configContext({ list: 'a', compareAs: 'text', order: 'ascending' }),
    host: (cmd) => {
      if (cmd === 'submit' && fail) throw Error('lost');
      return undefined;
    },
  });
  await ui.type('sortBy', 'x');
  assert.match(ui.text(), /Your last change wasn't saved/);
  fail = false;
  await ui.type('sortBy', 'y');
  assert.doesNotMatch(ui.text(), /Your last change wasn't saved/);
});

test('only the latest save decides the banner, whatever order the answers arrive in', async () => {
  for (const [settle, banner] of [
    [(first, second) => (second.resolve(), first.reject(Error('late'))), false],
    [(first, second) => (second.reject(Error('lost')), first.resolve()), true],
  ]) {
    const answers = [];
    const ui = await mount('sort-config.tsx', {
      productContext: configContext({ list: 'a', compareAs: 'text', order: 'ascending' }),
      host: (cmd) => {
        if (cmd !== 'submit') return undefined;
        const d = deferred();
        answers.push(d);
        return d.promise;
      },
    });
    await ui.type('sortBy', 'x');
    await ui.type('sortBy', 'y');
    assert.equal(answers.length, 2);
    settle(answers[0], answers[1]);
    await tick();
    assert.equal(/Your last change wasn't saved/.test(ui.text()), banner, String(banner));
  }
});

test('a partly saved action keeps its values and adds only the missing defaults', async () => {
  const ui = await mount('sort-config.tsx', {
    productContext: configContext({ list: 'x', compareAs: 'date' }),
  });
  assert.deepEqual(submits(ui), [{ list: 'x', compareAs: 'date', order: 'ascending' }]);
});

test("editing one field clears only that field's Automation message", async () => {
  const ui = await mount('sort-config.tsx', {
    productContext: configContext(
      { list: 'a', sortBy: 'b', compareAs: 'text', order: 'ascending' },
      { list: { message: 'L bad' }, sortBy: { message: 'S bad' } },
    ),
  });
  assert.deepEqual(errorText(ui), ['L bad', 'S bad']);
  await ui.type('list', 'c');
  assert.deepEqual(errorText(ui), ['S bad']);
});

test('an unlicensed production site sees the license message on the form', async () => {
  const ui = await mount('pick-config.tsx', {
    productContext: configContext({ list: 'a' }, undefined, 'PRODUCTION', { active: false }),
  });
  assert.deepEqual(ui.messages(), [
    {
      appearance: 'warning',
      title: null,
      text: 'List Functions for Jira Automation has no active subscription on this site. A site administrator can subscribe in Atlassian Administration.',
    },
  ]);
  const licensed = await mount('pick-config.tsx', {
    productContext: configContext({ list: 'a' }, undefined, 'PRODUCTION', { active: true }),
  });
  assert.deepEqual(licensed.messages(), []);
});
