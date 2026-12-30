# List Functions for Jira Automation

[![Check](https://github.com/srcplugins/atlassian-jira-list-functions/actions/workflows/check.yml/badge.svg?branch=main)](https://github.com/srcplugins/atlassian-jira-list-functions/actions/workflows/check.yml?query=branch%3Amain)

**Sort, filter and pick list items in Automation flows.**

Jira Automation can print a list and loop over it, but it can't sort a list a flow is given by a value you choose, or keep only the items that match. Add Sort list, Filter list or Pick item to any Automation flow. Pass it a list as a smart value, such as work item keys, an incoming webhook's array or JSON objects built from Lookup work items, and later steps get the result as a smart value to print, loop over or branch on.

## Features

- **Sort a list.** Sort plain values, or JSON objects by one attribute, as text, in natural order (`PLS-9` before `PLS-10`), as numbers or as dates, ascending or descending.
- **Keep the items that match.** Filter list keeps the items whose value equals, doesn't equal, contains, starts with, is greater than or is less than a value, or is empty or not empty.
- **Pick one item.** Pick item takes the first, last or Nth item, optionally after sorting, such as the most recently created work item.
- **Use the result in later steps.** Each item of the result has its value, its position in the input list and the whole item as JSON.
- **Clear failures.** Input the action can't use stops the flow, and its Audit log names the input and, where there is one, the item.

## Usage

In a flow, add **Sort list**, **Filter list** or **Pick item** and fill in its form. Each text field also takes smart values. The actions work in global flows and in flows for spaces of every type. The app adds no Rovo agent or action.

**The list.** Pass a JSON array, such as `{{webhookData.items.asJsonStringArray}}`, or for a list of objects a JSON template, such as `[{{#lookupIssues}}{"key":"{{key}}","created":"{{created}}"}{{^last}},{{/}}{{/}}]`. In a template, encode text that people write, such as `"summary":"{{summary.jsonEncode}}"`: otherwise a quote in it can end the value and add attributes or items of its own. A list without `[` is split at `, `, the way Automation prints a plain list (`{{lookupIssues.key}}` gives `ABC-1, ABC-2`), so items that contain `, ` need JSON. Objects must be flat: their values are text, numbers, true, false or null.

**The result.** Each item of the result has `value` (the item, or its attribute's value for an object), `index` (its position in the input list, from 0) and `json` (the whole item as JSON):

| Action      | Smart value                   | Example in a later step                                                            |
| ----------- | ----------------------------- | ---------------------------------------------------------------------------------- |
| Sort list   | `{{fetchedListSortedList}}`   | `{{fetchedListSortedList.value.join(", ")}}`                                       |
| Filter list | `{{fetchedListFilteredList}}` | `{{#fetchedListFilteredList}}{{value}} {{/}}`, `{{fetchedListFilteredList.size\|0}}` |
| Pick item   | `{{fetchedListPicked}}`       | `{{fetchedListPicked.value}}`, `{{fetchedListPicked.json}}`                        |

Sort list and Filter list give lists: a **For each** branch over one runs once per item (`{{item.value}}`), and `{{fetchedListSortedList.value.asJsonStringArray}}` passes the result to the next action. An empty result prints nothing, so give it a default where a number is needed: `{{fetchedListFilteredList.size|0}}`. Running the same action again replaces its result.

**Comparing.** Text compares alphabetically; equals, contains and starts with match exactly, including case. Number accepts numbers such as `-3.5` or `1e3`. Date accepts ISO 8601, such as `2026-12-31` or Jira's `2026-12-31T09:30:00.0+0000`; a time without an offset is UTC. Empty values, and objects without the attribute, sort last in either order and match only **Is empty** and **Does not equal**. To pick the latest date, sort descending and pick the first item.

**Limits.** A list holds up to 50,000 items, and a result up to 1,000,000 bytes, about what Automation keeps. Each item of a result carries its value, index and JSON, so Sort list returns at most about 23,500 one-character items, and fewer longer ones: filter first for long lists. Automation itself refuses a step whose inputs pass about 512 KB, before the app runs.

**When the action stops the flow.** The Audit log gives the reason: the list isn't a valid JSON array, has more than 50,000 items, or holds nested lists or objects, or a number with more digits than can be kept exactly; an attribute is named for plain values or for a list that isn't JSON, or none for objects (except in Pick item without sorting, which returns an object's JSON); a value isn't a number or date as chosen; contains or starts with is used with numbers or dates; Filter list has no value to compare with; Pick item's position is empty or isn't first, last or a number, its list is empty, or the position is past the end; a choice saved outside the form isn't one the form offers; or the result would pass 1,000,000 bytes. Messages count items from 1, while `index` counts from 0.

The actions return items as they are. When a later step puts them into JQL, a comment or a web request, escape them there as you would any smart value.

## Changes to Jira

- **Install.** Automation lists the **Sort list**, **Filter list** and **Pick item** actions. Nothing changes in your spaces.
- **Flow runs.** The actions change nothing in Jira: each returns its result to the flow, and Automation keeps it for the rest of that run.
- **Uninstall.** Flows that use the actions can no longer run them. Nothing is left behind.

## Permissions

The app has no scopes. It never reads or changes Jira: each action transforms only the values the flow passes it.

## Data

The list exists only in memory while the action runs, and the result goes back to Automation for the rest of the flow run. When an action stops the flow, its message in the flow's Audit log can quote up to 40 characters of the item or input that caused it; Automation keeps Audit log entries under its own retention. The app stores nothing, sends nothing outside Atlassian and logs nothing.

## Support

For questions, bug reports, or feature requests, email **support@srcplugins.com** or open an issue on [**GitHub**](https://github.com/srcplugins/atlassian-jira-list-functions/issues).

## License

[Apache License 2.0](LICENSE.md). Third-party production dependencies are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
