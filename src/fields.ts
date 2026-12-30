// The config form of each action: its inputs, keyed by the manifest's input names, in the order
// the form shows them. Text fields take smart values; a select stores one of its values.
interface Option {
  label: string;
  value: string;
}
export interface Field {
  name: string;
  label: string;
  help: string;
  /** The message when a required field is empty, or a select holds none of its values. */
  missing?: string;
  options?: Option[];
  /** What a new action saves before anything is changed. */
  initial?: string;
}

const list: Field = {
  name: 'list',
  label: 'List',
  help: 'A JSON array, such as {{webhookData.items.asJsonStringArray}}, or a smart value that gives a list. Without "[", the list is split at ", ".',
  missing: 'Enter the list.',
};
const compareAs: Field = {
  name: 'compareAs',
  label: 'Compare as',
  help: 'Natural puts item 2 before item 10. Dates are ISO 8601, such as 2026-12-31 or 2026-12-31T09:30:00+0000.',
  missing: 'Choose how to compare values.',
  options: [
    { label: 'Text', value: 'text' },
    { label: 'Natural', value: 'natural' },
    { label: 'Number', value: 'number' },
    { label: 'Date', value: 'date' },
  ],
  initial: 'text',
};
const sortBy: Field = {
  name: 'sortBy',
  label: 'Sort by (optional)',
  help: 'For a list of JSON objects, the attribute to sort by, such as priority. Leave empty for plain values.',
};
const ascending = { label: 'Ascending', value: 'ascending' };
const descending = { label: 'Descending', value: 'descending' };

export const sortFields: Field[] = [
  list,
  sortBy,
  compareAs,
  {
    name: 'order',
    label: 'Order',
    help: 'Empty values come last in either order.',
    missing: 'Choose the order.',
    options: [ascending, descending],
    initial: 'ascending',
  },
];

export const filterFields: Field[] = [
  list,
  {
    name: 'attribute',
    label: 'Attribute (optional)',
    help: 'For a list of JSON objects, the attribute to test, such as status. Leave empty for plain values.',
  },
  {
    name: 'operator',
    label: 'Keep items whose value',
    help: 'Contains and starts with match text exactly, including case. With dates, greater than means later.',
    missing: 'Choose a condition.',
    options: [
      { label: 'Equals', value: 'equals' },
      { label: 'Does not equal', value: 'notEquals' },
      { label: 'Contains', value: 'contains' },
      { label: 'Starts with', value: 'startsWith' },
      { label: 'Is greater than', value: 'greaterThan' },
      { label: 'Is less than', value: 'lessThan' },
      { label: 'Is empty', value: 'isEmpty' },
      { label: 'Is not empty', value: 'isNotEmpty' },
    ],
    initial: 'equals',
  },
  {
    name: 'value',
    label: 'Value',
    help: 'The value to compare with, which may be a smart value. Not used by is empty and is not empty.',
  },
  compareAs,
];

export const pickFields: Field[] = [
  list,
  {
    name: 'position',
    label: 'Position',
    help: 'first, last or a number from 1, which may be a smart value.',
    missing: 'Enter the position.',
    initial: 'first',
  },
  {
    name: 'order',
    label: 'Sort first',
    help: 'Sort the list before picking. Empty values come last in either order.',
    missing: 'Choose whether to sort first.',
    options: [{ label: "Don't sort", value: 'none' }, ascending, descending],
    initial: 'none',
  },
  {
    ...sortBy,
    help: "For a list of JSON objects, the attribute to sort by and the value to return, such as priority. Leave empty for plain values; without it and without sorting, an object's value is its JSON.",
  },
  compareAs,
];
