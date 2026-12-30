// An action's form in the flow builder. Automation keeps what `view.submit` last sent as the
// action's inputs, so every change sends all of them, keyed by the manifest's input names. When
// Automation found inputs invalid it says so in the context (`errors.invalidInputs`): each such
// field shows the message until it is edited.
// Plain TypeScript with React.createElement (`h`), so each action's resource (src/*-config.tsx)
// can import it.
import React, { useEffect, useRef, useState } from 'react';
import {
  ErrorMessage,
  HelperMessage,
  Label,
  RequiredAsterisk,
  SectionMessage,
  Select,
  Stack,
  Text,
  Textfield,
  useProductContext,
} from '@forge/react';
import { view } from '@forge/bridge';
import { licensed } from './shared/license.mjs';
import { unlicensedMessage } from './messages';
import type { Field } from './fields';

type Values = Record<string, string>;
// UI Kit's prop types want `children` among the props, which JSX supplies; here children are
// arguments, so the element type is loosened. tests/app.test.mjs checks the rendered props.
const h = (type: unknown, props?: Record<string, unknown> | null, ...children: React.ReactNode[]) =>
  React.createElement(type as React.ElementType, props, ...children);

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

/** The saved inputs and Automation's messages for invalid ones, keeping only strings. */
function fromExtension(extension: unknown) {
  const ext = record(extension);
  const inputs: Values = {};
  for (const [name, value] of Object.entries(record(record(ext.data).inputs)))
    if (typeof value === 'string') inputs[name] = value;
  const invalid: Values = {};
  for (const [name, entry] of Object.entries(record(record(ext.errors).invalidInputs))) {
    const message = record(entry).message;
    if (typeof message === 'string' && message) invalid[name] = message;
  }
  return { inputs, invalid };
}

export function ActionForm({ fields }: { fields: Field[] }) {
  const context = useProductContext();
  const values = useRef<Values | null>(null);
  const [errors, setErrors] = useState<Values>({});
  const [saveFailed, setSaveFailed] = useState(false);
  // Only the latest submit's answer decides the banner; earlier ones may settle after it.
  const submits = useRef(0);
  const saved = context ? fromExtension(context.extension) : null;
  const initial: Values = {};
  for (const f of fields) if (f.initial !== undefined) initial[f.name] = f.initial;
  if (saved && !values.current) values.current = { ...initial, ...saved.inputs };
  // Automation's messages, shown once the context arrives.
  const invalid = saved ? JSON.stringify(saved.invalid) : null;
  useEffect(() => {
    if (invalid) setErrors(JSON.parse(invalid) as Values);
  }, [invalid]);

  function send(change: Values) {
    values.current = { ...values.current, ...change };
    setErrors((now) => {
      const next = { ...now };
      for (const [name, value] of Object.entries(change)) {
        delete next[name];
        const f = fields.find((x) => x.name === name);
        if (f?.missing && !f.options && !value.trim()) next[name] = f.missing;
      }
      return next;
    });
    const submit = ++submits.current;
    view.submit(values.current).then(
      () => submit === submits.current && setSaveFailed(false),
      () => submit === submits.current && setSaveFailed(true),
    );
  }
  // A new action has none of the defaults yet: save the ones the form shows.
  const unsaved = Boolean(saved) && Object.keys(initial).some((n) => !(n in (saved?.inputs ?? {})));
  useEffect(() => {
    if (unsaved) send({});
  }, [unsaved]);
  if (!context || !values.current) return h(Text, null, 'Loading…');
  const unlicensed = !licensed({
    environmentType: context.environmentType,
    license: context.license,
  });
  const banner = (appearance: 'warning' | 'error', message: string) =>
    h(SectionMessage, { appearance }, h(Text, null, message));
  return h(
    Stack,
    { space: 'space.150' },
    unlicensed ? banner('warning', unlicensedMessage) : null,
    saveFailed
      ? banner('error', "Your last change wasn't saved. Edit the field again, or reload the flow.")
      : null,
    ...fields.map((f) => {
      const current = values.current?.[f.name] ?? '';
      const required = Boolean(f.missing);
      const chosen = f.options?.find((o) => o.value === current);
      const error = errors[f.name] ?? (f.options && !chosen ? f.missing : undefined);
      const control = f.options
        ? h(Select, {
            inputId: f.name,
            options: f.options,
            isRequired: true,
            isInvalid: Boolean(error),
            defaultValue: chosen,
            onChange: (option: { value: string }) => send({ [f.name]: option.value }),
          })
        : h(Textfield, {
            id: f.name,
            name: f.name,
            isRequired: required,
            isInvalid: Boolean(error),
            defaultValue: current,
            onChange: (e: { target: { value?: unknown } }) =>
              send({ [f.name]: String(e.target.value ?? '') }),
          });
      return h(
        Stack,
        { key: f.name, space: 'space.050' },
        h(Label, { labelFor: f.name }, f.label, required ? h(RequiredAsterisk) : null),
        control,
        error ? h(ErrorMessage, null, error) : h(HelperMessage, null, f.help),
      );
    }),
  );
}
