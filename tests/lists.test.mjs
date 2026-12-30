// The three action handlers (src/lists.ts) as Automation calls them: the step's inputs in, the
// LIST or OBJECT output or `{ errors }` out. Expected results are written out by hand from the
// inputs, never computed with the implementation's own helpers.
import './support/typescript-loader.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { licenseStates } from './support/license-states.mjs';
const { createAction, maxItems, maxResultBytes } = await import('../src/lists.ts');

const development = () => ({ environmentType: 'DEVELOPMENT' });
const run = (name, inputs, appContext = development) =>
  createAction(name, { appContext })({ ...inputs, context: { cloudId: 'x' } });
const sort = (inputs) => run('sort', inputs);
const filter = (inputs) => run('filter', inputs);
const pick = (inputs) => run('pick', inputs);
const values = (result) => result.map((e) => e.value);
const message = (result) => {
  assert.ok(result.errors, `expected errors, got ${JSON.stringify(result).slice(0, 200)}`);
  return result.errors[0].message;
};

test('every action refuses an unlicensed production site before reading its inputs', async () => {
  for (const name of ['sort', 'filter', 'pick'])
    for (const [state, app, allowed] of licenseStates) {
      // An unparseable list: only the license check can answer first.
      const result = await run(name, { list: '[1,', operator: 'isNotEmpty' }, () => app);
      if (allowed) assert.match(message(result), /isn't valid JSON/, `${name}, ${state}`);
      else
        assert.match(
          message(result),
          /^List Functions for Jira Automation has no active subscription on this site\./,
          `${name}, ${state}`,
        );
    }
});

test('Sort list returns value, index and json for each item, in order', async () => {
  assert.deepEqual(await sort({ list: '["pear, ripe","apple","Fig \\"x\\""]' }), [
    { value: 'apple', index: 1, json: '"apple"' },
    { value: 'Fig "x"', index: 2, json: '"Fig \\"x\\""' },
    { value: 'pear, ripe', index: 0, json: '"pear, ripe"' },
  ]);
});

test("Sort list splits Automation's plain rendering at comma and space", async () => {
  assert.deepEqual(values(await sort({ list: 'PLS-10, PLS-9, PLS-100' })), [
    'PLS-10',
    'PLS-100',
    'PLS-9',
  ]);
  assert.deepEqual(values(await sort({ list: 'PLS-10, PLS-9, PLS-100', compareAs: 'natural' })), [
    'PLS-9',
    'PLS-10',
    'PLS-100',
  ]);
  assert.deepEqual(await sort({ list: '   ' }), []);
  assert.deepEqual(values(await sort({ list: 'only' })), ['only']);
});

test('a plain list keeps an empty last item, as Automation renders ["b","a",""]', async () => {
  // Measured on development: Automation renders that array as "b, a, ".
  assert.deepEqual(await sort({ list: 'b, a, ' }), [
    { value: 'a', index: 1, json: '"a"' },
    { value: 'b', index: 0, json: '"b"' },
    { value: '', index: 2, json: '""' },
  ]);
  assert.deepEqual(
    (await filter({ list: ', ', operator: 'isEmpty' })).map((e) => e.index),
    [0, 1],
  );
  // Only the list's outer whitespace goes; items inside keep theirs.
  assert.deepEqual(values(await filter({ list: ' a,  b \n', operator: 'isNotEmpty' })), [
    'a',
    ' b',
  ]);
});

test('a plain list has no attributes, and the message says to pass JSON', async () => {
  // Automation renders a list of objects as "{name=pear, n=3}, {name=apple, n=1}".
  const rendered = '{name=pear, n=3}, {name=apple, n=1}';
  for (const result of [
    await sort({ list: rendered, sortBy: 'n' }),
    await filter({ list: rendered, attribute: 'n', operator: 'isNotEmpty' }),
    await pick({ list: rendered, position: 'first', sortBy: 'n' }),
  ])
    assert.equal(
      message(result),
      'The list isn\'t a JSON array, so its items have no attribute "n". Pass objects as JSON, such as [{{#lookupIssues}}{"key":"{{key}}"}{{^last}},{{/}}{{/}}].',
    );
});

test("a JSON number that can't be kept exactly stops the flow; exact ones of any size pass", async () => {
  for (const list of [
    '[12345678901234567891]',
    '[123456789.123456789]',
    '[0.123456789012345678]',
    '[1e400]',
    '[1e-400]',
    '[{"id":-1e400}]',
    '["a",9007199254740993]',
  ])
    assert.match(
      message(await sort({ list })),
      /^Item \d holds a number with more digits than can be kept exactly; pass it as text, in quotes\.$/,
      list,
    );
  assert.deepEqual(
    values(
      await sort({
        list: '[1e21, 9007199254740992, 0.1, -2.5e-300, 6.02e23, 1.0, -0, 1E2]',
        compareAs: 'number',
      }),
    ),
    ['-2.5e-300', '0', '0.1', '1', '100', '9007199254740992', '1e+21', '6.02e+23'],
  );
});

test('a number written with a long run of zeros is checked in time that grows with its length', async () => {
  // 100,000 zeros and then a 1: a digit a double can't keep, and a run of zeros that doesn't
  // reach the end of the number. Retrying the trim at every zero takes seconds.
  const zeros = '0'.repeat(100_000);
  let started = performance.now();
  const refused = await sort({ list: `[1.${zeros}1]`, compareAs: 'number' });
  let took = performance.now() - started;
  assert.equal(
    message(refused),
    'Item 1 holds a number with more digits than can be kept exactly; pass it as text, in quotes.',
  );
  assert.ok(took < 1000, `refusing took ${Math.round(took)} ms`);
  // The same zeros with nothing after them are the number 1, and ahead of a digit they are 10.
  started = performance.now();
  const kept = await sort({ list: `[10${zeros}e-100000, 1.${zeros}]`, compareAs: 'number' });
  took = performance.now() - started;
  assert.deepEqual(values(kept), ['1', '10']);
  assert.ok(took < 1000, `keeping took ${Math.round(took)} ms`);
});

test('Sort list compares numbers and dates by value, descending on request', async () => {
  assert.deepEqual(values(await sort({ list: '[10, "9", 1e2, "-3.5"]', compareAs: 'number' })), [
    '-3.5',
    '9',
    '10',
    '100',
  ]);
  const dates = [
    '2026-11-23T06:31:08.3+0000', // 06:31:08.300 UTC
    '2026-11-23', // 00:00 UTC
    '2026-11-23T08:00:00+02:00', // 06:00 UTC
    '2026-11-23T06:31:08Z',
  ];
  assert.deepEqual(values(await sort({ list: JSON.stringify(dates), compareAs: 'date' })), [
    '2026-11-23',
    '2026-11-23T08:00:00+02:00',
    '2026-11-23T06:31:08Z',
    '2026-11-23T06:31:08.3+0000',
  ]);
  assert.deepEqual(
    values(await sort({ list: '[3, 1, 2]', compareAs: 'number', order: 'descending' })),
    ['3', '2', '1'],
  );
});

test('dates: offsets in either direction, no offset as UTC, early years; impossible offsets stop', async () => {
  // 06:00+05:30 is 00:30 UTC; 01:00-05:00 is 06:00 UTC; 05:59:59 without an offset is UTC.
  assert.deepEqual(
    values(
      await sort({
        list: '["2026-11-23T01:00:00-05:00","2026-11-23T06:00:00+05:30","2026-11-23T00:45:00Z","2026-11-23T05:59:59"]',
        compareAs: 'date',
      }),
    ),
    [
      '2026-11-23T06:00:00+05:30',
      '2026-11-23T00:45:00Z',
      '2026-11-23T05:59:59',
      '2026-11-23T01:00:00-05:00',
    ],
  );
  assert.deepEqual(
    values(await sort({ list: '["1999-01-01","0050-01-01","0000-01-01"]', compareAs: 'date' })),
    ['0000-01-01', '0050-01-01', '1999-01-01'],
  );
  for (const bad of [
    '2026-01-01T00:00:00+99:99',
    '2026-01-01T00:00:00+24:00',
    '2026-01-01T00:00:00-0560',
  ])
    assert.equal(
      message(await sort({ list: JSON.stringify([bad]), compareAs: 'date' })),
      `Item 1's value "${bad}" isn't a date. Use ISO 8601, such as 2026-12-31 or 2026-12-31T09:30:00+0000.`,
    );
});

test('text that differs only in ways the collator ignores still has an order', async () => {
  // "a" followed by a zero-width space, and é composed against e with a combining accent.
  const zw = 'a\u200b';
  assert.deepEqual(
    values(await filter({ list: JSON.stringify([zw]), operator: 'greaterThan', value: 'a' })),
    [zw],
  );
  assert.deepEqual(
    await filter({ list: JSON.stringify([zw]), operator: 'lessThan', value: 'a' }),
    [],
  );
  assert.deepEqual(
    await filter({ list: JSON.stringify([zw]), operator: 'equals', value: 'a' }),
    [],
  );
  // Code-unit order: "e\u0301" (0x65) before "\u00e9" (0xe9), whatever the input order.
  assert.deepEqual(values(await sort({ list: JSON.stringify(['\u00e9', 'e\u0301']) })), [
    'e\u0301',
    '\u00e9',
  ]);
  assert.deepEqual(values(await sort({ list: JSON.stringify(['e\u0301', '\u00e9']) })), [
    'e\u0301',
    '\u00e9',
  ]);
});

test('Sort list orders JSON objects by an attribute, empty values last, ties stable', async () => {
  const list = JSON.stringify([
    { key: 'A-1', rank: 2 },
    { key: 'A-2' },
    { key: 'A-3', rank: 1 },
    { key: 'A-4', rank: null },
    { key: 'A-5', rank: 2 },
  ]);
  for (const order of ['ascending', 'descending']) {
    const result = await sort({ list, sortBy: 'rank', compareAs: 'number', order });
    assert.deepEqual(
      result.map((e) => JSON.parse(e.json).key),
      order === 'ascending'
        ? ['A-3', 'A-1', 'A-5', 'A-2', 'A-4']
        : ['A-1', 'A-5', 'A-3', 'A-2', 'A-4'],
    );
  }
  const [first] = await sort({ list, sortBy: 'rank', compareAs: 'number' });
  assert.deepEqual(first, { value: '1', index: 2, json: '{"key":"A-3","rank":1}' });
});

test('Sort list stops the flow on values it cannot compare, naming the item', async () => {
  const cases = [
    [{ list: '[1, "two"]', compareAs: 'number' }, 'Item 2\'s value "two" isn\'t a number.'],
    [{ list: '["0x10"]', compareAs: 'number' }, 'Item 1\'s value "0x10" isn\'t a number.'],
    [{ list: '["2026-02-30"]', compareAs: 'date' }, /Item 1's value "2026-02-30" isn't a date/],
    [{ list: '["23/11/2026"]', compareAs: 'date' }, /isn't a date\. Use ISO 8601/],
    [{ list: '[{"a":1}]' }, 'Item 1 is an object: enter the attribute to compare.'],
    [{ list: '["x"]', sortBy: 'a' }, /^Item 1 isn't an object, so it has no attribute "a"/],
    [{ list: '[[1]]' }, /^Item 1 holds a list or an object inside it/],
    [{ list: '[{"a":{"b":1}}]', sortBy: 'a' }, /^Item 1 holds a list or an object inside it/],
    [{ list: '[1,' }, /^The list starts with "\[" but isn't valid JSON/],
    [
      { list: '["a"]', compareAs: 'size' },
      'Compare as must be one of text, natural, number, date; it is "size".',
    ],
    [{ list: '["a"]', order: 'up' }, 'Order must be one of ascending, descending; it is "up".'],
  ];
  for (const [inputs, expected] of cases) {
    const text = message(await sort(inputs));
    if (expected instanceof RegExp) assert.match(text, expected, inputs.list);
    else assert.equal(text, expected, inputs.list);
  }
});

test('an attribute is an own property: __proto__ and constructor are only names', async () => {
  const list = '[{"__proto__":"b","constructor":"y"},{"__proto__":"a"}]';
  assert.deepEqual(values(await sort({ list, sortBy: '__proto__' })), ['a', 'b']);
  assert.deepEqual(values(await sort({ list, sortBy: 'constructor' })), ['y', '']);
  assert.deepEqual(values(await filter({ list, attribute: 'toString', operator: 'isEmpty' })), [
    '',
    '',
  ]);
});

test('Filter list keeps matching items in their input order', async () => {
  const list = '["apple","Apple","banana","","apricot"]';
  const kept = async (operator, value, more = {}) =>
    values(await filter({ list, operator, value, ...more }));
  assert.deepEqual(await kept('equals', 'apple'), ['apple']);
  assert.deepEqual(await kept('notEquals', 'apple'), ['Apple', 'banana', '', 'apricot']);
  assert.deepEqual(await kept('contains', 'an'), ['banana']);
  assert.deepEqual(await kept('startsWith', 'ap'), ['apple', 'apricot']);
  assert.deepEqual(await kept('isEmpty', ''), ['']);
  assert.deepEqual(await kept('isNotEmpty', ''), ['apple', 'Apple', 'banana', 'apricot']);
  assert.deepEqual(await kept('lessThan', 'b'), ['apple', 'Apple', 'apricot']);
  assert.deepEqual(await kept('greaterThan', 'apricot'), ['banana']);
  const result = await filter({ list, operator: 'startsWith', value: 'ap' });
  assert.deepEqual(
    result.map((e) => e.index),
    [0, 4],
  );
});

test('Filter list compares numbers, dates and natural text by value', async () => {
  const objects = JSON.stringify([
    { key: 'A-1', points: '8', due: '2026-12-01' },
    { key: 'A-2', points: 13, due: '2026-12-24T10:00:00Z' },
    { key: 'A-3', points: '' },
    { key: 'A-4', points: 3.0, due: '2027-01-02' },
  ]);
  const keys = (result) => result.map((e) => JSON.parse(e.json).key);
  const by = (attribute, operator, value, compareAs) =>
    filter({ list: objects, attribute, operator, value, compareAs });
  assert.deepEqual(keys(await by('points', 'greaterThan', '5', 'number')), ['A-1', 'A-2']);
  assert.deepEqual(keys(await by('points', 'equals', '3', 'number')), ['A-4']);
  assert.deepEqual(keys(await by('points', 'notEquals', '3', 'number')), ['A-1', 'A-2', 'A-3']);
  assert.deepEqual(keys(await by('due', 'lessThan', '2026-12-24', 'date')), ['A-1']);
  assert.deepEqual(keys(await by('due', 'greaterThan', '2026-12-31T23:59:59Z', 'date')), ['A-4']);
  assert.deepEqual(keys(await by('due', 'isEmpty', '', 'text')), ['A-3']);
  const [item] = await by('points', 'equals', '13', 'number');
  assert.deepEqual(item, {
    value: '13',
    index: 1,
    json: '{"key":"A-2","points":13,"due":"2026-12-24T10:00:00Z"}',
  });
  assert.deepEqual(
    values(
      await filter({
        list: 'v1, v02, v2, v10',
        operator: 'equals',
        value: 'v2',
        compareAs: 'natural',
      }),
    ),
    ['v02', 'v2'],
  );
});

test('Filter list stops the flow on a missing value or a condition that cannot apply', async () => {
  assert.equal(
    message(await filter({ list: '["a"]', operator: 'equals', value: ' ' })),
    'Enter the value to compare with.',
  );
  assert.equal(
    message(await filter({ list: '["1"]', operator: 'contains', value: '1', compareAs: 'number' })),
    'Contains compares text: choose Compare as text or natural.',
  );
  assert.equal(
    message(
      await filter({ list: '["1"]', operator: 'greaterThan', value: 'ten', compareAs: 'number' }),
    ),
    'The value "ten" isn\'t a number.',
  );
  assert.equal(
    message(await filter({ list: '["1"]', value: 'x' })),
    'Operator must be one of equals, notEquals, contains, startsWith, greaterThan, lessThan, isEmpty, isNotEmpty; it is "".',
  );
  assert.equal(
    message(await filter({ list: '["1"]', operator: 'like', value: 'x' })),
    'Operator must be one of equals, notEquals, contains, startsWith, greaterThan, lessThan, isEmpty, isNotEmpty; it is "like".',
  );
});

test('Pick item returns one item as an OBJECT output, by position or after sorting', async () => {
  const list = '["pear","apple","fig"]';
  assert.deepEqual(await pick({ list, position: 'first' }), {
    value: 'pear',
    index: 0,
    json: '"pear"',
  });
  assert.deepEqual(await pick({ list, position: 'LAST' }), {
    value: 'fig',
    index: 2,
    json: '"fig"',
  });
  assert.deepEqual(await pick({ list, position: ' 2 ' }), {
    value: 'apple',
    index: 1,
    json: '"apple"',
  });
  assert.deepEqual(await pick({ list, position: '1', order: 'ascending' }), {
    value: 'apple',
    index: 1,
    json: '"apple"',
  });
  assert.deepEqual(await pick({ list, position: 'first', order: 'descending' }), {
    value: 'pear',
    index: 0,
    json: '"pear"',
  });
  assert.equal((await pick({ list, position: 'LAST' })).value, 'fig');
});

test('Pick item stops the flow when Position renders empty, never picking the first', async () => {
  for (const position of ['', '   ', undefined])
    assert.equal(
      message(await pick({ list: 'a, b', position })),
      'Enter the position: first, last or a whole number from 1.',
      String(position),
    );
});

test('Pick item gives an object its JSON as value, or the attribute when one is named', async () => {
  const list = '[{"key":"A-1","rank":2},{"key":"A-2","rank":1}]';
  assert.deepEqual(await pick({ list, position: 'last' }), {
    value: '{"key":"A-2","rank":1}',
    index: 1,
    json: '{"key":"A-2","rank":1}',
  });
  assert.deepEqual(await pick({ list, position: 'first', sortBy: 'key' }), {
    value: 'A-1',
    index: 0,
    json: '{"key":"A-1","rank":2}',
  });
  assert.deepEqual(
    await pick({
      list,
      position: 'first',
      order: 'ascending',
      sortBy: 'rank',
      compareAs: 'number',
    }),
    { value: '1', index: 1, json: '{"key":"A-2","rank":1}' },
  );
});

test('Pick item stops the flow outside the list', async () => {
  assert.equal(
    message(await pick({ list: '[]', position: 'first' })),
    'The list is empty, so there is no item to pick.',
  );
  assert.equal(
    message(await pick({ list: 'a, b, c', position: '4' })),
    'Position 4 is past the end of the list, which has 3 items.',
  );
  assert.equal(
    message(await pick({ list: 'a', position: '999999999' })),
    'Position 999999999 is past the end of the list, which has 1 item.',
  );
  for (const position of ['0', '-1', '1.5', 'second', '{{n}}', '01', '1000000000'])
    assert.match(
      message(await pick({ list: 'a', position })),
      /^Position must be first, last or a whole number from 1; it is /,
      position,
    );
});

test('the item cap and the result size cap stop the flow with the bound', async () => {
  const many = JSON.stringify(Array.from({ length: maxItems + 1 }, (_, i) => i));
  assert.equal(
    message(await sort({ list: many })),
    'The list has 50,001 items; the most is 50,000 items.',
  );
  const atCap = JSON.stringify(Array.from({ length: maxItems }, () => 1));
  assert.deepEqual(await filter({ list: atCap, operator: 'isEmpty' }), []);
  // One item of n characters comes back as [{"value":"x…x","index":0,"json":"\"x…x\""}]:
  // 2n + 38 bytes, so 499,981 characters is exactly 1,000,000 bytes.
  assert.equal(maxResultBytes, 1_000_000);
  assert.equal((await sort({ list: JSON.stringify(['x'.repeat(499_981)]) })).length, 1);
  assert.equal(
    message(await sort({ list: JSON.stringify(['x'.repeat(499_982)]) })),
    'The result would be 1,000,002 bytes, and this action returns at most 1,000,000. Filter the list first, or pass fewer or shorter items.',
  );
  // Bytes, not characters: 250,000 two-byte characters are 1,000,038 bytes.
  assert.match(
    message(await sort({ list: JSON.stringify(['\u00e9'.repeat(250_000)]) })),
    /^The result would be 1,000,038 bytes/,
  );
  // 11,000 items of 30 characters: 1,099,891 bytes, worked out by hand from the entry's shape.
  const item = 'x'.repeat(30);
  assert.match(
    message(await sort({ list: JSON.stringify(Array.from({ length: 11_000 }, () => item)) })),
    /^The result would be 1,099,891 bytes/,
  );
  // The README's ceiling for one-character items: 23,514 fit, 23,515 don't.
  assert.equal((await sort({ list: JSON.stringify(Array(23_514).fill('a')) })).length, 23_514);
  assert.ok((await sort({ list: JSON.stringify(Array(23_515).fill('a')) })).errors);
});

test('messages quote at most 40 characters of a value or input', async () => {
  const long = 'y'.repeat(60);
  const quoted = `"${'y'.repeat(40)}…"`;
  assert.equal(
    message(await sort({ list: JSON.stringify([long]), compareAs: 'number' })),
    `Item 1's value ${quoted} isn't a number.`,
  );
  assert.equal(
    message(await sort({ list: '["a"]', compareAs: long })),
    `Compare as must be one of text, natural, number, date; it is ${quoted}.`,
  );
  assert.equal(
    message(await pick({ list: '["a"]', position: long })),
    `Position must be first, last or a whole number from 1; it is ${quoted}.`,
  );
});

test('nothing is logged, on success or refusal', async () => {
  const lines = [];
  const original = {
    log: console.log,
    info: console.info,
    warn: console.warn,
    error: console.error,
  };
  for (const level of Object.keys(original)) console[level] = (...args) => lines.push(args);
  try {
    await sort({ list: '["secret-value"]' });
    await filter({ list: '["secret-value"]', operator: 'equals', value: 'secret-input' });
    await pick({ list: '["secret-value"]', position: '9' });
    await sort({ list: JSON.stringify(['x'.repeat(499_982)]) });
  } finally {
    Object.assign(console, original);
  }
  assert.deepEqual(lines, []);
});
