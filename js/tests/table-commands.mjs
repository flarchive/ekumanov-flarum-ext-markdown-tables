// Table commands (Codex review T1/T2, PR #1) against a real ProseMirror schema built from nodes.js's content specs. Run: npm test
import { Schema } from 'prosemirror-model';
import { EditorState, TextSelection } from 'prosemirror-state';
const dir = new URL('../src/forum/tiptap', import.meta.url).href;
const { insertTable, removeRow, removeColumn, tableToMarkdown, markdownToTable, inMarkdownTable, plainSeparatorDashes } = await import(dir + '/commands.js');

const schema = new Schema({ nodes: {
  doc: { content: 'block+' }, paragraph: { group: 'block', content: 'inline*' }, text: { group: 'inline' },
  table: { group: 'block', content: 'tableHead tableBody*' }, tableHead: { content: 'tableRow' }, tableBody: { content: 'tableRow+' },
  codeBlock: { group: 'block', content: 'text*', code: true, attrs: { language: { default: null } } },
  tableRow: { content: '(tableCell | tableHeader)+' },
  tableCell: { content: 'inline*', attrs: { style: { default: null } } }, tableHeader: { content: 'inline*', attrs: { style: { default: null } } },
}});
const n = schema.nodes, t = (s) => schema.text(s);
const row = (type, ...xs) => n.tableRow.create(null, xs.map((x) => n[type].create(null, t(x))));
const table = (head, ...bodies) => n.table.create(null, [n.tableHead.create(null, head), ...bodies.map((rows) => n.tableBody.create(null, rows))]);
const docOf = (tbl) => n.doc.create(null, [tbl, n.paragraph.create()]);
// Put the cursor inside the cell containing `needle`.
const at = (doc, needle) => { let pos = null; doc.descendants((node, p) => { if (pos === null && node.isText && node.text === needle) pos = p + 1; }); return EditorState.create({ doc, selection: TextSelection.create(doc, pos) }); };
const run = (cmd, state) => { let out = null; const ok = cmd({ state, dispatch: (tr) => { out = tr.doc; } }); const can = cmd({ state, dispatch: undefined }); return { ok, can, doc: out }; };
const texts = (doc) => { const r = []; doc.descendants((node) => { if (node.type.name === 'tableRow') { r.push(node.textContent.length ? [...Array(node.childCount)].map((_, i) => node.child(i).textContent).join('|') : ''); return false; } return true; }); return r; };
const results = []; const check = (name, cond, extra = '') => results.push(`${cond ? 'PASS' : 'FAIL'} ${name} ${extra}`);

// 1. Only body row of the only body: unavailable, nothing deleted.
let r = run(removeRow(), at(docOf(table(row('tableHeader', 'H1', 'H2'), [row('tableCell', 'a', 'b')])), 'a'));
check('last body row: unavailable', r.ok === false && r.can === false && r.doc === null, JSON.stringify({ ok: r.ok, can: r.can, deleted: r.doc && texts(r.doc) }));
// 2. Last row of one body while another body exists: only that body goes.
r = run(removeRow(), at(docOf(table(row('tableHeader', 'H1', 'H2'), [row('tableCell', 'a', 'b')], [row('tableCell', 'c', 'd')])), 'a'));
check('last row of one of two bodies: removes that body', r.ok && r.doc && JSON.stringify(texts(r.doc)) === JSON.stringify(['H1|H2', 'c|d']) && r.doc.check() === undefined, JSON.stringify(r.doc && texts(r.doc)));
// 3. Ordinary row removal still works.
r = run(removeRow(), at(docOf(table(row('tableHeader', 'H1', 'H2'), [row('tableCell', 'a', 'b'), row('tableCell', 'c', 'd')])), 'a'));
check('ordinary row removal', r.ok && JSON.stringify(texts(r.doc)) === JSON.stringify(['H1|H2', 'c|d']), JSON.stringify(r.doc && texts(r.doc)));
// 4. One-cell synthetic header above wider rows, cursor in the header: column 0 goes from wider rows only.
r = run(removeColumn(), at(docOf(table(row('tableHeader', 'H'), [row('tableCell', 'a', 'b', 'c')])), 'H'));
check('one-cell header: column removed, table kept', r.ok && r.doc && JSON.stringify(texts(r.doc)) === JSON.stringify(['H', 'b|c']) && r.doc.check() === undefined, JSON.stringify(r.doc && texts(r.doc)));
// 5. Truly single-column table: unavailable.
r = run(removeColumn(), at(docOf(table(row('tableHeader', 'H'), [row('tableCell', 'a')])), 'a'));
check('single column everywhere: unavailable', r.ok === false && r.can === false && r.doc === null);
// 6. Ordinary column removal.
r = run(removeColumn(), at(docOf(table(row('tableHeader', 'H1', 'H2'), [row('tableCell', 'a', 'b')])), 'b'));
check('ordinary column removal', r.ok && JSON.stringify(texts(r.doc)) === JSON.stringify(['H1', 'a']), JSON.stringify(r.doc && texts(r.doc)));
// T2: clamp at the command boundary.
const size = (rows, cols) => { const st = EditorState.create({ doc: n.doc.create(null, n.paragraph.create()) }); let d; insertTable(rows, cols)({ state: st, dispatch: (tr) => { d = tr.doc; } }); let tbl; d.descendants((x) => { if (x.type.name === 'table') { tbl = x; return false; } }); let rowsN = 0, colsN = 0; tbl.descendants((x) => { if (x.type.name === 'tableRow') { rowsN++; colsN = Math.max(colsN, x.childCount); return false; } }); return [rowsN, colsN]; };
for (const [args, want] of [[[50, 20], [50, 20]], [[51, 20], [50, 20]], [[50, 21], [50, 20]], [[1e9, 1e9], [50, 20]], [['abc', NaN], [4, 3]], [[2, 1], [2, 1]]]) {
  const got = size(...args); check(`insertTable(${args}) → ${want}`, JSON.stringify(got) === JSON.stringify(want), JSON.stringify(got));
}
// PR #1: table <-> pipe text. Tiptap hands a command one shared transaction as state.tr, plus chained commands.
const tiptap = (cmd, state) => {
  const tr = state.tr; let focused = false;
  const props = { state: { schema: state.schema, selection: state.selection, tr }, dispatch: () => {}, commands: { setTextSelection: (p) => tr.setSelection(TextSelection.create(tr.doc, p)), focus: () => { focused = true; } } };
  const can = cmd({ ...props, dispatch: undefined }); const untouched = !tr.docChanged; const ok = cmd(props);
  return { ok, can, untouched, focused, state: state.apply(tr) };
};
const parent = (state) => state.selection.$head.parent;
const serializer = { serialize: (doc) => texts(doc).join('\n') + '\n\n' };
const source = at(docOf(table(row('tableHeader', 'H1', 'H2'), [row('tableCell', 'a', 'b')])), 'a');
r = tiptap(tableToMarkdown(serializer), source);
check('edit as markdown: pipe text, cursor in it, focused', r.ok && r.can && r.untouched && r.focused && inMarkdownTable(r.state) && parent(r.state).textContent === 'H1|H2\na|b' && r.state.doc.check() === undefined);
check('edit as markdown: unavailable outside a table', run(tableToMarkdown(serializer), r.state).ok === false);
const pipeState = r.state;
const parsed = (...nodes) => ({ parse: () => n.doc.create(null, nodes) });
const good = table(row('tableHeader', 'H1', 'H2'), [row('tableCell', 'a', 'b')]), para = n.paragraph.create(null, t('note'));
r = tiptap(markdownToTable(parsed(good)), pipeState);
check('show as table: cursor in its first cell, focused', r.ok && r.can && r.untouched && r.focused && parent(r.state).type.name === 'tableHeader' && parent(r.state).textContent === 'H1');
r = tiptap(markdownToTable(parsed(para, good)), pipeState);
check('show as table: text before the table', r.ok && parent(r.state).textContent === 'H1' && r.state.doc.firstChild.textContent === 'note');
for (const [name, nodes] of [['not a table', [para]], ['header only', [table(row('tableHeader', 'H1', 'H2'))]]]) {
  r = tiptap(markdownToTable(parsed(...nodes)), pipeState);
  check(`show as table: unavailable, text kept (${name})`, r.ok === false && r.can === false && r.state.doc.eq(pipeState.doc));
}
// Dashes that a phone's keyboard turned into en/em dashes.
for (const [name, text, want] of [
  ['iPhone dashes', '| a | b |\n| —- | —- |\n| 1 | 2 |', '| a | b |\n| --- | --- |\n| 1 | 2 |'],
  ['alignment, no outer pipes', 'a | b\n:—-: | –:\n1 | 2', 'a | b\n:---: | --:\n1 | 2'],
  ['text before the table', 'note\n\n| a | b |\n|—-|—-|\n| 1 | 2 |', 'note\n\n| a | b |\n|---|---|\n| 1 | 2 |'],
  ['dashes in cells kept', '| — | b |\n| --- | --- |\n| — | — |', '| — | b |\n| --- | --- |\n| — | — |'],
  ['dashes in cells kept, separator fixed', '| — | b |\n| —- | --- |\n| — | – |', '| — | b |\n| --- | --- |\n| — | – |'],
  ['no separator row', '| a | b |\n| 1 — 2 | 2 |', '| a | b |\n| 1 — 2 | 2 |'],
]) check(`separator dashes: ${name}`, plainSeparatorDashes(text) === want, JSON.stringify(plainSeparatorDashes(text)));
let given; r = tiptap(markdownToTable({ parse: (text) => { given = text; return n.doc.create(null, [good]); } }), at(n.doc.create(null, [n.codeBlock.create({ language: 'mdtable' }, t('| a |\n| —- |\n| 1 |'))]), '| a |\n| —- |\n| 1 |'));
check('show as table: parses the plain dashes', r.ok && given === '| a |\n| --- |\n| 1 |', JSON.stringify(given));
console.log(results.join('\n'));
if (results.some((line) => line.startsWith('FAIL'))) process.exit(1);
