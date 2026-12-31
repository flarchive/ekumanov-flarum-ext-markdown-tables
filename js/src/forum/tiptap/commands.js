// Tiptap v3 commands for table editing. Each command receives `{ state, dispatch }`
// from Tiptap's command system and either mutates a transaction or returns false.

const TABLE_NODE_NAMES = ['table', 'tableHead', 'tableBody', 'tableRow', 'tableCell', 'tableHeader'];

function inTable(state) {
    return TABLE_NODE_NAMES.includes(state.selection.$head.parent.type.name);
}

function inTableHeader(state) {
    return state.selection.$head.parent.type.name === 'tableHeader';
}

function findAncestorDepth(state, name) {
    const $head = state.selection.$head;
    for (let depth = $head.depth; depth >= 0; depth--) {
        if ($head.node(depth).type.name === name) return depth;
    }
    return -1;
}

// Insert a fresh table at the selection. The header is always the first row.
// Cells are seeded with a single space so they survive markdown round-tripping
// (PipeTables drops empty cells).
// The insert form's limits, enforced here too so no caller can allocate more.
export const MAX_ROWS = 50;
export const MAX_COLS = 20;

function clampInt(value, min, max, fallback) {
    const n = Math.floor(Number(value));
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

export function insertTable(numRows = 4, numCols = 3) {
    numRows = clampInt(numRows, 2, MAX_ROWS, 4);
    numCols = clampInt(numCols, 1, MAX_COLS, 3);

    return ({ state, dispatch }) => {
        const schema = state.schema;
        if (!schema.nodes.table) return false;
        if (!dispatch) return true;

        const fillCell = (type) => type.create(null, schema.text(' '));

        const headerRow = schema.nodes.tableRow.create(
            null,
            Array.from({ length: numCols }, () => fillCell(schema.nodes.tableHeader))
        );
        const head = schema.nodes.tableHead.create(null, headerRow);

        const bodyRows = Array.from({ length: Math.max(1, numRows - 1) }, () =>
            schema.nodes.tableRow.create(
                null,
                Array.from({ length: numCols }, () => fillCell(schema.nodes.tableCell))
            )
        );
        const body = schema.nodes.tableBody.create(null, bodyRows);

        const table = schema.nodes.table.createChecked(null, [head, body]);

        let tr = state.tr.replaceSelectionWith(table);

        // Make sure there's a paragraph after the table so the user has somewhere
        // to keep typing. ProseMirror won't let the doc end on a table.
        const afterPos = tr.selection.to;
        if (afterPos >= tr.doc.content.size) {
            tr = tr.insert(afterPos, schema.nodes.paragraph.create());
        }

        dispatch(tr.scrollIntoView());
        return true;
    };
}

export function deleteTable() {
    return ({ state, dispatch }) => {
        if (!inTable(state)) return false;
        const tableDepth = findAncestorDepth(state, 'table');
        if (tableDepth === -1) return false;
        if (!dispatch) return true;

        const $head = state.selection.$head;
        const start = $head.before(tableDepth);
        const end = $head.after(tableDepth);
        dispatch(state.tr.delete(start, end).scrollIntoView());
        return true;
    };
}

export function addRow(before = false) {
    return ({ state, dispatch }) => {
        if (!inTable(state) || inTableHeader(state)) return false;
        const rowDepth = findAncestorDepth(state, 'tableRow');
        if (rowDepth === -1) return false;
        if (!dispatch) return true;

        const schema = state.schema;
        const $head = state.selection.$head;
        const currentRow = $head.node(rowDepth);
        const newCells = [];
        currentRow.forEach((cell) => {
            newCells.push(schema.nodes.tableCell.create(cell.attrs, schema.text(' ')));
        });
        const newRow = schema.nodes.tableRow.create(null, newCells);

        const insertPos = before ? $head.before(rowDepth) : $head.after(rowDepth);
        dispatch(state.tr.insert(insertPos, newRow).scrollIntoView());
        return true;
    };
}

export function removeRow() {
    return ({ state, dispatch }) => {
        if (!inTable(state) || inTableHeader(state)) return false;
        const rowDepth = findAncestorDepth(state, 'tableRow');
        const bodyDepth = findAncestorDepth(state, 'tableBody');
        const tableDepth = findAncestorDepth(state, 'table');
        if (rowDepth === -1 || bodyDepth === -1 || tableDepth === -1) return false;

        const $head = state.selection.$head;
        const body = $head.node(bodyDepth);

        // The last row of a body: remove that body if another one is left.
        // The table's last body row stays (the command is unavailable): a
        // header-only pipe table doesn't parse back as a table, and deleting
        // the whole table is the explicit "Delete table" action's job.
        if (body.childCount === 1) {
            let bodies = 0;
            $head.node(tableDepth).forEach((node) => {
                if (node.type.name === 'tableBody') bodies++;
            });
            if (bodies < 2) return false;
            if (!dispatch) return true;

            dispatch(state.tr.delete($head.before(bodyDepth), $head.after(bodyDepth)).scrollIntoView());
            return true;
        }

        if (!dispatch) return true;

        const start = $head.before(rowDepth);
        const end = $head.after(rowDepth);
        dispatch(state.tr.delete(start, end).scrollIntoView());
        return true;
    };
}

// For column ops we walk every row in the table and stamp/strip a cell at the
// same index in each row. Indexes are computed from the current cell's index
// in its parent row.
export function addColumn(before = false) {
    return ({ state, dispatch }) => {
        if (!inTable(state)) return false;
        const tableDepth = findAncestorDepth(state, 'table');
        const rowDepth = findAncestorDepth(state, 'tableRow');
        if (tableDepth === -1 || rowDepth === -1) return false;
        if (!dispatch) return true;

        const schema = state.schema;
        const $head = state.selection.$head;
        const cellIndex = $head.index(rowDepth);
        const tableStart = $head.before(tableDepth);
        const table = $head.node(tableDepth);

        const insertions = [];
        table.descendants((node, pos) => {
            if (node.type.name === 'tableRow') {
                if (cellIndex < node.childCount) {
                    const target = node.child(cellIndex);
                    // Walk the row to find the absolute start of the target cell.
                    let cellAbsStart = tableStart + 1 + pos + 1; // table open + row pos + row open
                    for (let i = 0; i < cellIndex; i++) {
                        cellAbsStart += node.child(i).nodeSize;
                    }
                    const insertAt = before ? cellAbsStart : cellAbsStart + target.nodeSize;
                    const newCell = target.type.create(target.attrs, schema.text(' '));
                    insertions.push({ pos: insertAt, node: newCell });
                }
                return false;
            }
            return true;
        });

        let tr = state.tr;
        for (let i = insertions.length - 1; i >= 0; i--) {
            tr = tr.insert(insertions[i].pos, insertions[i].node);
        }
        dispatch(tr.scrollIntoView());
        return true;
    };
}

export function removeColumn() {
    return ({ state, dispatch }) => {
        if (!inTable(state)) return false;
        const tableDepth = findAncestorDepth(state, 'table');
        const rowDepth = findAncestorDepth(state, 'tableRow');
        if (tableDepth === -1 || rowDepth === -1) return false;

        const $head = state.selection.$head;
        const cellIndex = $head.index(rowDepth);
        const tableStart = $head.before(tableDepth);
        const table = $head.node(tableDepth);

        // Rows can differ in width (a pasted sheet with a one-cell header).
        // Only when even the widest row has a single cell is there no column
        // to remove; the whole table goes only through "Delete table".
        let widest = 0;
        table.descendants((node) => {
            if (node.type.name === 'tableRow') {
                widest = Math.max(widest, node.childCount);
                return false;
            }
            return true;
        });
        if (widest <= 1) return false;
        if (!dispatch) return true;

        const removals = [];
        table.descendants((node, pos) => {
            if (node.type.name === 'tableRow') {
                // A row's last cell stays: a row can't be empty.
                if (cellIndex < node.childCount && node.childCount > 1) {
                    const target = node.child(cellIndex);
                    let cellAbsStart = tableStart + 1 + pos + 1;
                    for (let i = 0; i < cellIndex; i++) {
                        cellAbsStart += node.child(i).nodeSize;
                    }
                    removals.push({ from: cellAbsStart, to: cellAbsStart + target.nodeSize });
                }
                return false;
            }
            return true;
        });

        let tr = state.tr;
        for (let i = removals.length - 1; i >= 0; i--) {
            tr = tr.delete(removals[i].from, removals[i].to);
        }
        dispatch(tr.scrollIntoView());
        return true;
    };
}

export { inTable };

// Language of the code block that holds a table's pipe text while the user
// edits it as markdown.
export const MARKDOWN_TABLE_LANGUAGE = 'mdtable';

export function inMarkdownTable(state) {
    const parent = state.selection.$head.parent;
    return parent.type.name === 'codeBlock' && parent.attrs.language === MARKDOWN_TABLE_LANGUAGE;
}

// Replace the table around the cursor with a code block of its pipe text.
export function tableToMarkdown(serializer) {
    return ({ state, dispatch, commands }) => {
        const tableDepth = findAncestorDepth(state, 'table');
        if (!serializer || tableDepth === -1 || !state.schema.nodes.codeBlock) return false;
        if (!dispatch) return true;

        const schema = state.schema;
        const $head = state.selection.$head;
        const start = $head.before(tableDepth);
        const text = serializer.serialize(schema.topNodeType.create(null, $head.node(tableDepth))).trim();
        const block = schema.nodes.codeBlock.create({ language: MARKDOWN_TABLE_LANGUAGE }, schema.text(text));

        dispatch(state.tr.replaceWith(start, $head.after(tableDepth), block));
        commands.setTextSelection(start + 1);
        // The menu click took the focus; give it back so typing lands in the
        // pipe text.
        commands.focus();
        return true;
    };
}

// A table's separator row in which each dash may also be an en or em dash.
const SEPARATOR_ROW = /^\s*\|?(\s*:?[-–—]+:?\s*\|)*\s*:?[-–—]+:?\s*\|?\s*$/;

// Phones turn typed dashes into en and em dashes: on an iPhone `---` becomes
// `—-`, which no longer separates a table's header from its rows. Put the plain
// dashes back in the first separator row, and only there: the same characters
// in a cell are the author's.
export function plainSeparatorDashes(text) {
    const lines = text.split('\n');
    const index = lines.findIndex((line, i) => i > 0 && lines[i - 1].includes('|') && SEPARATOR_ROW.test(line));
    if (index === -1) return text;

    lines[index] = lines[index].replace(/[–—]/g, '--');
    return lines.join('\n');
}

// Offset of the first table in the parsed pipe text, or -1 if the text isn't
// a table yet. A header without body rows doesn't count: the post formatter
// renders it as plain text.
function tableOffset(doc) {
    let found = -1;
    doc.forEach((node, offset) => {
        if (found === -1 && node.type.name === 'table' && node.childCount > 1) found = offset;
    });
    return found;
}

// Parse the pipe text in the current code block back into a table. Unavailable
// while the text isn't a valid table, so half-edited pipes stay editable
// instead of turning into a paragraph.
export function markdownToTable(parser) {
    return ({ state, dispatch, commands }) => {
        if (!parser || !inMarkdownTable(state)) return false;

        const $head = state.selection.$head;
        const doc = parser.parse(plainSeparatorDashes($head.parent.textContent));
        const offset = tableOffset(doc);
        if (offset === -1) return false;
        if (!dispatch) return true;

        const start = $head.before();
        dispatch(state.tr.replaceWith(start, $head.after(), doc.content));
        // Into the first header cell: past the opening of table, head, row, cell.
        commands.setTextSelection(start + offset + 4);
        commands.focus();
        return true;
    };
}
