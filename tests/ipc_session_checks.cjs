// Pure module checks: no network, accounts, device tokens, DB or hardware.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('../IPCSIM/frontend/node_modules/typescript');
const source = fs.readFileSync('IPCSIM/frontend/src/operatorSession.ts', 'utf8');
const output = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
const storage = new Map([['edgeOperatorSession', 'fixture-a']]);
const sandbox = { exports: {}, localStorage: { getItem: key => storage.get(key) || null } };
vm.runInNewContext(output, sandbox);
const { acceptOperator, clearOperator, operatorCan, commandPermission } = sandbox.exports;
const identity = { id: 7, username: 'fixture', authenticated: true, roles: ['arbitrary-role-name'], permissions: ['inventory.move'] };
assert.equal(operatorCan('inventory.move', 'fixture-a'), false);
acceptOperator('fixture-a', identity);
assert.equal(operatorCan('inventory.move', 'fixture-a'), true);
assert.equal(operatorCan('cabinet.control', 'fixture-a'), false);
assert.equal(operatorCan('inventory.move', 'fixture-b'), false);
// Role names never imply a grant.
acceptOperator('fixture-a', { ...identity, roles: ['Admin'], permissions: [] });
assert.equal(operatorCan('cabinet.control', 'fixture-a'), false);
acceptOperator('fixture-a', identity);
storage.set('edgeOperatorSession', 'fixture-b');
assert.equal(operatorCan('inventory.move', 'fixture-a'), false);
acceptOperator('fixture-b', { ...identity, id: 8, permissions: ['environment.view'] });
assert.equal(operatorCan('inventory.move', 'fixture-b'), false);
clearOperator();
assert.equal(operatorCan('environment.view', 'fixture-b'), false);
for (const malformed of [{ ...identity, id: 0 }, { ...identity, permissions: 'inventory.move' }, { ...identity, authenticated: false }, { ...identity, roles: null }]) {
  assert.throws(() => acceptOperator('fixture-b', malformed));
  assert.equal(operatorCan('inventory.move', 'fixture-b'), false);
}
for (const path of ['/operator/operations', '/operator/operations/fixture/confirm', '/operator/operations/fixture/finish']) {
  assert.equal(commandPermission(path), 'inventory.move');
}
for (const path of ['/operator/device-commands', '/operator/simulation-recovery', '/operator/simulation-check', '/operator/simulation-stop', '/operator/maintenance/acknowledge']) {
  assert.equal(commandPermission(path), 'cabinet.control');
}
assert.equal(commandPermission('/operator/login'), null);
assert.equal(commandPermission('/operator/logout'), null);
console.log('PASS: verified grants, malformed identity, account isolation, no role inference, existing command permissions');
