// Exercise the real interceptor without network/browser/device credentials.
const assert = require('node:assert/strict');
const fs = require('node:fs'), vm = require('node:vm');
const ts = require('../IPCSIM/frontend/node_modules/typescript');
const diagnostics = [], events = [];
const storage = new Map([['token', 'fixture-secret-device'], ['edgeOperatorSession', 'fixture-secret-operator']]);
let rejectResponse, clearCount = 0;
const api = { interceptors: { request: { use() {} }, response: { use(ok, failure) { rejectResponse = failure; } } } };
const source = fs.readFileSync('IPCSIM/frontend/src/api/client.ts', 'utf8')
  .replaceAll('import.meta', '({ env: { BASE_URL: "/ui/" } })');
const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true } }).outputText;
const sandbox = {
  exports: {},
  require: name => name === 'axios' ? { create: () => api } : name.includes('operatorSession')
    ? { clearOperator: () => clearCount++, OPERATOR_INVALIDATED: 'invalidated', operatorCan: () => false, commandPermission: () => null }
    : { recordError: error => diagnostics.push(error) },
  localStorage: { getItem: key => storage.get(key), removeItem: key => storage.delete(key) },
  window: { location: {}, dispatchEvent: event => events.push(event) },
  CustomEvent: class { constructor(name, options) { this.type = name; this.detail = options.detail; } },
};
vm.runInNewContext(code, sandbox);
(async () => {
  const original = {
    config: { headers: { Authorization: 'fixture-secret-device', 'X-Operator-Session': 'fixture-secret-operator' }, data: '{"password":"fixture-secret-password"}' },
    response: { status: 403, data: { detail: 'Operator permission denied' } },
  };
  await assert.rejects(rejectResponse(original), error => {
    assert.equal(error.response.status, 403);
    assert.equal(error.config, undefined);
    return true;
  });
  assert.equal(events.length, 0, 'Permission refusal alone is not an expired identity');
  assert.equal(clearCount, 0);
  await assert.rejects(rejectResponse({ ...original, response: { status: 422, data: { detail: [{ loc: ['body'], msg: 'Invalid value', input: 'fixture-secret-password' }] } } }));
  assert(!JSON.stringify(diagnostics).includes('fixture-secret'), 'Diagnostics must exclude passwords and tokens');
  await assert.rejects(rejectResponse({ ...original, response: { status: 403, data: { detail: 'Server session is no longer valid; sign in again' } } }));
  assert.equal(events.length, 1);
  assert.equal(clearCount, 1);
  console.log('PASS: IPC diagnostics exclude credentials; permission denial and session invalidation stay distinct');
})().catch(error => { console.error(error); process.exitCode = 1; });
