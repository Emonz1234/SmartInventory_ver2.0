const assert = require('node:assert/strict');
const { findings, catalog } = require('./audit-i18n.cjs');
const plural = new Set(['{0} movement step{1}',' · {0} command{1} waiting','· {0} command{1} waiting']);
// Symbolic keys (productFilter.count) hold no text, so their two languages are compared with each other.
const symbolic = /^[a-z]\w*(\.\w+)+$/;
for (const [key, values] of Object.entries(catalog)) {
  assert.ok(Array.isArray(values) && values.length === 2, key);
  for (const value of values) {
    assert.ok(typeof value === 'string' && value.trim(), key);
    const placeholders = new Set(value.match(/\{\d+\}/g) || []);
    if (plural.has(key)) placeholders.add('{1}');
    assert.deepEqual([...placeholders].sort(), [...new Set((symbolic.test(key) ? values[0] : key).match(/\{\d+\}/g) || [])].sort(), `Placeholders: ${key}`);
    assert.doesNotMatch(value,/\bundefined\b|T\? \{0\}|ti\?p c\?n/,key);
  }
}
const technical = /^(Smart Inventory(?: · IPCSIM)?|SI|SKU \*|mm|rack\.|&middot;|&times;|&middot; \+|&middot; Rack|\. Rack|· ID)$/;
const missing = findings.filter(row => row.kind === 'translation' && !row.known || row.kind !== 'translation' && !technical.test(row.value));
assert.deepEqual(missing,[], 'Untranslated UI copy or missing catalog key');
console.log(`PASS ${Object.keys(catalog).length} bilingual keys; placeholder parity and static UI coverage across both frontends.`);
