// The Pick item action's form in the flow builder (src/form.ts; its inputs are in src/fields.ts).
import React from 'react';
import ForgeReconciler from '@forge/react';
import { ActionForm } from './form';
import { pickFields } from './fields';

ForgeReconciler.render(<ActionForm fields={pickFields} />);
