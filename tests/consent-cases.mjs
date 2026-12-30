// Inputs for the shared needs-consent contract (tests/consent.test.mjs). The actions hold no
// scopes and make no request at all (tests/wiring.test.mjs checks that), so there is no
// needs-consent error to let through.
const reason = 'An Automation action that makes no request (tests/wiring.test.mjs)';
export const exempt = { sortList: reason, filterList: reason, pickItem: reason };
