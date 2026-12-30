// Hosted acceptance for List Functions for Jira Automation (`npx forge-test suite <name> [--only a,b]`): delivery to the
// Forge development environment, then the journeys in tests/hosted. A failed delivery step stops
// it. The journeys create their own Automation flows and delete them (tests/hosted).

/** The guarded Forge CLI wrapper (only development without the owner's opt-in). */
export const forge = ['node', 'config/forge.mjs'];

/**
 * What the hosted runs change, so other apps' runs can share the site: this app's installation
 * and the marked global Automation flows the journeys create and delete. They touch no space.
 */
export const leaseUses = ['app:list-functions', 'automation:list-functions-flows'];

const step = (name, command, env = {}, more = {}) => ({ name, command, env, ...more });
const prerequisite = (name, command) => step(name, command, {}, { prerequisite: true });
const forgeTest = (...args) => ['npx', 'forge-test', ...args];

const doctor = prerequisite('Jira credentials', forgeTest('doctor'));
const deploy = prerequisite('Deploy to development', [
  ...forge,
  'deploy',
  '-e',
  'development',
  '--non-interactive',
]);
const install = prerequisite('Install or upgrade on the primary site', forgeTest('install'));
const journeys = step('Feature journeys', forgeTest('lane', 'features'));

export const suites = {
  features: [doctor, deploy, install, journeys],
  full: [doctor, deploy, install, journeys],
  // Publish deploys its tagged build to development itself, then runs this.
  release: [doctor, install, journeys],
};
