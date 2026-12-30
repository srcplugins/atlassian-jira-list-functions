import { getAppContext } from '@forge/api';
import { createAction } from './lists';

const appContext = () => {
  const c = getAppContext();
  return { environmentType: c.environmentType, license: c.license };
};
export const sortList = createAction('sort', { appContext });
export const filterList = createAction('filter', { appContext });
export const pickItem = createAction('pick', { appContext });
