// The three Automation actions, Sort list, Filter list and Pick item. Each one reads only the
// inputs Automation resolved for the step: a list, as a JSON array or as Automation's default
// rendering ("a, b, c"), and its options. Nothing here calls Jira, stores anything or leaves the
// function. A returned `{ errors }` stops the flow with that message in its Audit log; a returned
// array fills a LIST output, and a plain object an OBJECT output.
// Every input is untrusted (webhook payloads, work item text): no regular expression comes from an
// input, attributes are read as own properties only, and the size bounds below hold before
// Automation's own, which drops a larger result with an empty message.
// Nothing is logged: a refusal's message goes to the flow's Audit log, and anything else that
// throws reaches Forge's own logs.
import { licensed } from './shared/license.mjs';
import { unlicensedMessage } from './messages';

export const maxItems = 50_000;
export const maxResultBytes = 1_000_000;

type Scalar = string | number | boolean | null;
type Item = Scalar | { [attribute: string]: Scalar };
interface Entry {
  value: string;
  index: number;
  json: string;
}
type Errors = { errors: { message: string }[] };
type Result = Entry[] | Entry | Errors;
export interface ListDeps {
  appContext: () => { environmentType?: unknown; license?: unknown };
}

const compareModes = ['text', 'natural', 'number', 'date'] as const;
type Compare = (typeof compareModes)[number];
const operators = [
  'equals',
  'notEquals',
  'contains',
  'startsWith',
  'greaterThan',
  'lessThan',
  'isEmpty',
  'isNotEmpty',
] as const;
type Operator = (typeof operators)[number];

/** A refusal the flow author can act on; its message goes to the Audit log. */
class InputError extends Error {}

const text = (value: unknown) => (typeof value === 'string' ? value : '');
const isObject = (item: unknown): item is Record<string, unknown> =>
  typeof item === 'object' && item !== null && !Array.isArray(item);
const isScalar = (value: unknown): value is Scalar =>
  value === null || ['string', 'number', 'boolean'].includes(typeof value);
/** A value as the flow sees it: text verbatim, numbers and booleans as JSON writes them. */
const show = (value: Scalar | undefined) =>
  value === null || value === undefined ? '' : String(value);
/** A value quoted in a message, shortened so one huge item doesn't fill the Audit log. */
const quote = (value: string) =>
  JSON.stringify(value.length > 40 ? `${value.slice(0, 40)}…` : value);
const count = (n: number) => `${n.toLocaleString('en-US')} item${n === 1 ? '' : 's'}`;

/** A JSON number's decimal value, as sign, significant digits and exponent ("-12e3"). */
function decimal(source: string): string | undefined {
  const match = /^(-?)(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/.exec(source);
  if (!match) return undefined;
  const [, sign = '', whole = '', fraction = '', exponent = '0'] = match;
  const digits = `${whole}${fraction}`.replace(/^0+/, '');
  if (!digits) return '0';
  // Trailing zeros go in one pass from the end: /0+$/ starts over at every zero of a run that
  // stops short of the end, which takes seconds on a number of 100,000 digits.
  let end = digits.length;
  while (digits[end - 1] === '0') end--;
  const significant = digits.slice(0, end);
  const power = Number(exponent) - fraction.length + digits.length - significant.length;
  return `${sign}${significant}e${power}`;
}

/** Stands in for a number JSON.parse couldn't keep exactly, so the item check can name it. */
const inexact = Symbol('inexact');
/**
 * JSON.parse, with every number checked against its source text: one a double can't hold
 * (12345678901234567891, 0.123456789012345678, 1e400, 1e-400) would come back changed.
 */
const parseJson = (json: string): unknown =>
  JSON.parse(json, (_key, value: unknown, context?: { source?: string }) =>
    typeof value === 'number' &&
    (!Number.isFinite(value) || decimal(String(context?.source)) !== decimal(String(value)))
      ? inexact
      : value,
  );

interface List {
  items: Item[];
  /** Whether it came as JSON; a plain list's items are text, with no attributes. */
  json: boolean;
}

/**
 * The list input. Starting with `[`, it must be a JSON array of strings, numbers, booleans, nulls
 * or flat objects; otherwise it is Automation's rendering of a plain list, split at ", ". Empty
 * input is an empty list.
 */
function parseList(input: string): List {
  const trimmed = input.trim();
  if (!trimmed) return { items: [], json: false };
  let items: unknown[];
  const json = trimmed.startsWith('[');
  if (json) {
    try {
      // Starting with "[", valid JSON is always an array.
      items = parseJson(trimmed) as unknown[];
    } catch {
      throw new InputError(
        'The list starts with "[" but isn\'t valid JSON. Pass a JSON array, for example with .asJsonStringArray.',
      );
    }
  } else {
    // Split before trimming, so a last item that is empty ("a, b, ") stays an empty item;
    // only the list's outer whitespace goes.
    items = input.split(', ');
    items[0] = String(items[0]).trimStart();
    items[items.length - 1] = String(items[items.length - 1]).trimEnd();
  }
  if (items.length > maxItems)
    throw new InputError(`The list has ${count(items.length)}; the most is ${count(maxItems)}.`);
  items.forEach((item, i) => {
    const values = isObject(item) ? Object.values(item) : [item];
    if (values.includes(inexact))
      throw new InputError(
        `Item ${i + 1} holds a number with more digits than can be kept exactly; pass it as text, in quotes.`,
      );
    if (!values.every(isScalar))
      throw new InputError(
        `Item ${i + 1} holds a list or an object inside it; items must be text, numbers or flat objects.`,
      );
  });
  return { items: items as Item[], json };
}

/** The value an item is compared by: itself, or its attribute (undefined when it has none). */
function field(item: Item, attribute: string, position: number, json = true): Scalar | undefined {
  if (attribute) {
    if (!json)
      throw new InputError(
        `The list isn't a JSON array, so its items have no attribute ${quote(attribute)}. Pass objects as JSON, such as [{{#lookupIssues}}{"key":"{{key}}"}{{^last}},{{/}}{{/}}].`,
      );
    if (!isObject(item))
      throw new InputError(
        `Item ${position} isn't an object, so it has no attribute ${quote(attribute)}. Leave the attribute empty for a list of plain values.`,
      );
    return Object.hasOwn(item, attribute) ? item[attribute] : undefined;
  }
  if (isObject(item))
    throw new InputError(`Item ${position} is an object: enter the attribute to compare.`);
  return item;
}

const empty = (value: Scalar | undefined) => show(value).trim() === '';

// Numbers as JSON writes them, with optional sign; no hex, no thousands separators, no Infinity.
const numberPattern = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
// ISO 8601 dates and date-times, including Jira's `2026-11-23T06:31:08.3+0000`. Without an
// offset a time is UTC.
const datePattern =
  /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?(Z|[+-]\d{2}:?\d{2})?)?$/;

function parseNumber(value: Scalar): number | undefined {
  if (typeof value === 'number') return value;
  const trimmed = show(value).trim();
  return numberPattern.test(trimmed) ? Number(trimmed) : undefined;
}

function parseDate(value: Scalar): number | undefined {
  const match = datePattern.exec(show(value).trim());
  if (!match) return undefined;
  const [, y = '', mo = '', d = '', h = '0', mi = '0', s = '0', fraction = '', zone = 'Z'] = match;
  const [year, month, day, hour, minute, second] = [y, mo, d, h, mi, s].map(Number) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  // Date.UTC reads years 0 to 99 as 1900 to 1999; setUTCFullYear takes them as given.
  const check = new Date(0);
  check.setUTCFullYear(year, month - 1, day);
  check.setUTCHours(hour, minute, second, Number(fraction.padEnd(3, '0').slice(0, 3)));
  const time = check.getTime();
  // Date.UTC rolls 2026-02-30 over into March: refuse anything that doesn't round-trip.
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day ||
    hour > 23 ||
    minute > 59 ||
    second > 59
  )
    return undefined;
  if (zone === 'Z') return time;
  const sign = zone.startsWith('-') ? -1 : 1;
  const digits = zone.slice(1).replace(':', '');
  const [offsetHours, offsetMinutes] = [Number(digits.slice(0, 2)), Number(digits.slice(2))];
  if (offsetHours > 23 || offsetMinutes > 59) return undefined;
  return time - sign * (offsetHours * 60 + offsetMinutes) * 60_000;
}

const textOrder = new Intl.Collator('en');
const naturalOrder = new Intl.Collator('en', { numeric: true });

type Key = string | number;
/** The comparable key of a non-empty value, or an error naming the item. */
function key(value: Scalar, mode: Compare, what: string): Key {
  if (mode === 'number') {
    const n = parseNumber(value);
    if (n === undefined || !Number.isFinite(n))
      throw new InputError(`${what} ${quote(show(value))} isn't a number.`);
    return n;
  }
  if (mode === 'date') {
    const t = parseDate(value);
    if (t === undefined)
      throw new InputError(
        `${what} ${quote(show(value))} isn't a date. Use ISO 8601, such as 2026-12-31 or 2026-12-31T09:30:00+0000.`,
      );
    return t;
  }
  return show(value);
}

function compareKeys(a: Key, b: Key, mode: Compare) {
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  const [x, y] = [String(a), String(b)];
  if (mode === 'natural') return naturalOrder.compare(x, y);
  // Text is equal only when identical, so text the collator can't tell apart (a zero-width
  // space, another Unicode form) still has an order: by code unit.
  return textOrder.compare(x, y) || (x < y ? -1 : x > y ? 1 : 0);
}

function choose<T extends string>(
  value: string,
  allowed: readonly T[],
  fallback: T,
  name: string,
): T {
  const chosen = value.trim() || fallback;
  if (!(allowed as readonly string[]).includes(chosen))
    throw new InputError(`${name} must be one of ${allowed.join(', ')}; it is ${quote(chosen)}.`);
  return chosen as T;
}

/** An item without an attribute chosen: a plain value itself, an object as its JSON. */
const whole = (item: Item): Scalar => (isObject(item) ? JSON.stringify(item) : item);

const entry = (item: Item, index: number, value: Scalar | undefined): Entry => ({
  value: show(value),
  index,
  json: JSON.stringify(item),
});

/** The items in order: empty values last in either direction, ties in their input order. */
function sorted(
  { items, json }: List,
  attribute: string,
  mode: Compare,
  descending: boolean,
): Entry[] {
  const keyed = items.map((item, index) => {
    const value = field(item, attribute, index + 1, json);
    return {
      item,
      index,
      value,
      key: empty(value) ? null : key(value as Scalar, mode, `Item ${index + 1}'s value`),
    };
  });
  keyed.sort((a, b) => {
    if (a.key === null || b.key === null)
      return (a.key === null ? 1 : 0) - (b.key === null ? 1 : 0);
    const order = compareKeys(a.key, b.key, mode);
    return descending ? -order : order;
  });
  return keyed.map(({ item, index, value }) => entry(item, index, value));
}

/** The sort options of Sort list and Pick item: Sort by, Compare as and Order. */
function sortOptions(given: Record<string, unknown>, orders: readonly string[], fallback: string) {
  return {
    attribute: text(given.sortBy).trim(),
    mode: choose(text(given.compareAs), compareModes, 'text', 'Compare as'),
    order: choose(text(given.order), orders, fallback, 'Order'),
  };
}

function sortList(given: Record<string, unknown>): Entry[] {
  const list = parseList(text(given.list));
  const { attribute, mode, order } = sortOptions(given, ['ascending', 'descending'], 'ascending');
  return sorted(list, attribute, mode, order === 'descending');
}

function filterList(given: Record<string, unknown>): Entry[] {
  const { items, json } = parseList(text(given.list));
  const attribute = text(given.attribute).trim();
  const mode = choose(text(given.compareAs), compareModes, 'text', 'Compare as');
  const operator = choose(text(given.operator), operators, '' as Operator, 'Operator');
  const raw = text(given.value);
  const needsValue = operator !== 'isEmpty' && operator !== 'isNotEmpty';
  if (
    (operator === 'contains' || operator === 'startsWith') &&
    (mode === 'number' || mode === 'date')
  )
    throw new InputError(
      `${operator === 'contains' ? 'Contains' : 'Starts with'} compares text: choose Compare as text or natural.`,
    );
  if (needsValue && raw.trim() === '') throw new InputError('Enter the value to compare with.');
  const target = needsValue ? key(raw, mode, 'The value') : '';
  const kept: Entry[] = [];
  items.forEach((item, index) => {
    const value = field(item, attribute, index + 1, json);
    let match: boolean;
    if (operator === 'isEmpty') match = empty(value);
    else if (operator === 'isNotEmpty') match = !empty(value);
    else if (empty(value)) match = operator === 'notEquals';
    else if (operator === 'contains') match = show(value).includes(raw);
    else if (operator === 'startsWith') match = show(value).startsWith(raw);
    else {
      const k = key(value as Scalar, mode, `Item ${index + 1}'s value`);
      const order = compareKeys(k, target, mode);
      // Text equality is exact; natural, number and date are equal when they sort together.
      const same = mode === 'text' ? k === target : order === 0;
      if (operator === 'equals') match = same;
      else if (operator === 'notEquals') match = !same;
      else if (operator === 'greaterThan') match = order > 0;
      else match = order < 0;
    }
    if (match) kept.push(entry(item, index, value));
  });
  return kept;
}

function pickItem(given: Record<string, unknown>): Entry {
  const input = parseList(text(given.list));
  const { attribute, mode, order } = sortOptions(
    given,
    ['none', 'ascending', 'descending'],
    'none',
  );
  // Case doesn't matter ("Last" is last). Empty is refused, not read as first: a Position smart
  // value that renders empty would otherwise pick the first item silently.
  const position = text(given.position).trim().toLowerCase();
  if (!position) throw new InputError('Enter the position: first, last or a whole number from 1.');
  const list =
    order === 'none'
      ? input.items.map((item, index) =>
          entry(
            item,
            index,
            attribute ? field(item, attribute, index + 1, input.json) : whole(item),
          ),
        )
      : sorted(input, attribute, mode, order === 'descending');
  if (!list.length) throw new InputError('The list is empty, so there is no item to pick.');
  let n: number;
  if (position === 'first') n = 1;
  else if (position === 'last') n = list.length;
  else if (/^[1-9]\d{0,8}$/.test(position)) n = Number(position);
  else
    throw new InputError(
      `Position must be first, last or a whole number from 1; it is ${quote(position)}.`,
    );
  if (n > list.length)
    throw new InputError(
      `Position ${n} is past the end of the list, which has ${count(list.length)}.`,
    );
  return list[n - 1] as Entry;
}

const actions = { sort: sortList, filter: filterList, pick: pickItem };

const fail = (message: string): Errors => ({ errors: [{ message }] });

/** One action's handler: the license first, then its inputs, then the result's size. */
export function createAction(name: keyof typeof actions, { appContext }: ListDeps) {
  return async (inputs: unknown): Promise<Result> => {
    if (!licensed(appContext())) return fail(unlicensedMessage);
    const given = isObject(inputs) ? inputs : {};
    let result: Entry[] | Entry;
    try {
      result = actions[name](given);
    } catch (error) {
      if (!(error instanceof InputError)) throw error;
      return fail(error.message);
    }
    const bytes = Buffer.byteLength(JSON.stringify(result));
    if (bytes > maxResultBytes)
      return fail(
        `The result would be ${bytes.toLocaleString('en-US')} bytes, and this action returns at most ${maxResultBytes.toLocaleString('en-US')}. Filter the list first, or pass fewer or shorter items.`,
      );
    return result;
  };
}
