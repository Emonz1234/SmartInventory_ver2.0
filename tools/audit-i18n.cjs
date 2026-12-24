const fs = require('node:fs');
const path = require('node:path');
const ts = require('../IPCSIM/frontend/node_modules/typescript');
const catalog = { ...require('../Server/frontend/src/locales/messages.json'), ...require('../Server/frontend/src/locales/system.json') };
const known = new Set(Object.entries(catalog).flatMap(([key, values]) => [key, ...values]));
const findings = [];
function scan(folder) {
  for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
    const file = path.join(folder, entry.name);
    if (entry.isDirectory()) scan(file);
    else if (/\.[jt]sx$/.test(file)) {
      const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
      // This file's own t(vi, en) helper carries both languages inline.
      const inline = /\bt = \(vi, en\)/.test(source.text);
      function add(node, kind, value) {
        if (kind !== 'translation') value = value.replace(/\s+/g, ' ').trim();
        if (!/[A-Za-zÀ-ỹ]{2}/.test(value)) return;
        findings.push({ file, line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1, kind, value, known: known.has(value) });
      }
      function visit(node) {
        if (ts.isJsxText(node)) add(node, 'jsx', node.text);
        if (ts.isJsxAttribute(node) && ['title','label','placeholder','aria-label','helperText','alt'].includes(node.name.text) && node.initializer && ts.isStringLiteral(node.initializer)) add(node, 'attribute', node.initializer.text);
        if (ts.isCallExpression(node) && !(inline && node.expression.getText(source) === 't') && ['t','uiText','localeText','localeTemplate','sharedText','errorText','statusText'].includes(node.expression.getText(source)) && node.arguments[0] && ts.isStringLiteral(node.arguments[0])) add(node, 'translation', node.arguments[0].text);
        ts.forEachChild(node, visit);
      }
      visit(source);
    }
  }
}
scan('Server/frontend/src'); scan('IPCSIM/frontend/src');
fs.mkdirSync('.tools', {recursive:true});
fs.writeFileSync('.tools/i18n-audit.json', JSON.stringify(findings, null, 2));
const missing = findings.filter(f => !f.known);
module.exports = { findings, catalog };
if (require.main === module) {
console.log(JSON.stringify({ total: findings.length, missing: missing.length, missingTranslations: missing.filter(f => f.kind === 'translation').length }));
for (const item of findings.filter(f => f.kind !== 'translation' || !f.known)) console.log(`${item.file}:${item.line} ${item.kind} ${item.known ? '' : 'MISSING '}${item.value}`);
}
