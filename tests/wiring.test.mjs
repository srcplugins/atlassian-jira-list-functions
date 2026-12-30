// The deployed entry point, src/index.ts, with the real @forge/api over a fake Forge runtime. It
// pins what the other tests cannot, because they inject `appContext`: that each manifest handler
// exists, that the license checked is the one Forge reports for the invocation, that no action
// makes a request, and that each action's inputs are the ones its form sends.
import './support/typescript-loader.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { licenseStates } from './support/license-states.mjs';
import { runtime } from './support/forge-entry.mjs';

const manifest = parse(readFileSync(new URL('../manifest.yml', import.meta.url), 'utf8'));
const licensed = { environmentType: 'PRODUCTION', license: { active: true } };
// What Automation hands each function: the step's inputs by name, plus its own context.
const invocation = (inputs) => ({
  ...inputs,
  context: { cloudId: 'synthetic' },
  contextToken: 'opaque',
});
const exports = { sort: 'sortList', filter: 'filterList', pick: 'pickItem' };

runtime(licensed);
const entry = await import('../src/index.ts');
const fields = await import('../src/fields.ts');

test('every manifest function names an export of src/index.ts, and each action a function', () => {
  for (const fn of manifest.modules.function) {
    const [file, name] = fn.handler.split('.');
    assert.equal(file, 'index', fn.key);
    assert.equal(name, exports[fn.key], fn.key);
    assert.equal(typeof entry[name], 'function', `src/index.ts exports no ${name}`);
  }
  assert.deepEqual(manifest.modules['automation:actionProvider'][0].actions, [
    'sort-list',
    'filter-list',
    'pick-item',
  ]);
  assert.deepEqual(
    manifest.modules.action.map((a) => [a.key, a.function, a.actionVerb, a.config.resource]),
    [
      ['sort-list', 'sort', 'GET', 'sort-config'],
      ['filter-list', 'filter', 'GET', 'filter-config'],
      ['pick-item', 'pick', 'GET', 'pick-config'],
    ],
  );
  assert.equal(manifest.permissions, undefined, 'the app holds no scopes');
});

test('the output smart values are {{fetchedListSortedList}}, …FilteredList and …Picked', () => {
  // Automation names an output from GET ("fetched"), the domain, the entity and LIST (measured).
  assert.deepEqual(
    manifest.modules.action.map((a) => a.outputContext),
    [
      { entityName: 'sorted', outputType: 'LIST', outputDomain: 'list' },
      { entityName: 'filtered', outputType: 'LIST', outputDomain: 'list' },
      { entityName: 'picked', outputType: 'OBJECT', outputDomain: 'list' },
    ],
  );
  for (const action of manifest.modules.action)
    assert.deepEqual(Object.keys(action.outputs), ['value', 'index', 'json'], action.key);
});

test("each action's inputs are the ones its form sends, and only the form's required ones are required", () => {
  const forms = {
    'sort-list': fields.sortFields,
    'filter-list': fields.filterFields,
    'pick-item': fields.pickFields,
  };
  for (const action of manifest.modules.action) {
    const form = forms[action.key];
    assert.deepEqual(
      Object.keys(action.inputs),
      form.map((f) => f.name),
      action.key,
    );
    // Written out: only the text inputs an action can't run without are required; a select
    // always holds a choice, and an empty one falls back to its default.
    const required = {
      'sort-list': ['list'],
      'filter-list': ['list'],
      'pick-item': ['list', 'position'],
    };
    assert.deepEqual(
      Object.entries(action.inputs)
        .filter(([, input]) => input.required)
        .map(([name]) => name),
      required[action.key],
      action.key,
    );
    const resource = manifest.resources.find((r) => r.key === action.config.resource);
    const source = readFileSync(new URL(`../${resource.path}`, import.meta.url), 'utf8');
    const list = {
      'sort-list': 'sortFields',
      'filter-list': 'filterFields',
      'pick-item': 'pickFields',
    };
    assert.match(source, new RegExp(`fields=\\{${list[action.key]}\\}`), resource.path);
  }
});

test('the actions answer under the license Forge reports, and make no request', async () => {
  const inputs = { list: '["b","a"]', operator: 'isNotEmpty', position: 'first' };
  for (const [state, app, allowed] of licenseStates)
    for (const name of Object.values(exports)) {
      const requests = runtime(app);
      const result = await entry[name](invocation(inputs));
      assert.deepEqual(requests, [], `${name}, ${state}`);
      if (allowed) assert.equal(result.errors, undefined, `${name}, ${state}`);
      else assert.match(result.errors[0].message, /has no active subscription on this site/, state);
    }
});
