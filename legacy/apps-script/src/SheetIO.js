/**
 * All direct spreadsheet reads and writes.
 *
 * Sheets is slow one cell at a time, so everything here works on whole ranges:
 * the engine loads the grid once, mutates it in memory, and writes it back in
 * a single call.
 */

var SheetIO = (function () {

  function getOrCreateSheet(name) {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sheet = ss.getSheetByName(name);
    if (!sheet) sheet = ss.insertSheet(name);
    return sheet;
  }

  function uniqueSheetName(base) {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var name = base.slice(0, 90);
    var n = 2;
    while (ss.getSheetByName(name)) {
      name = base.slice(0, 85) + ' (' + n + ')';
      n++;
    }
    return name;
  }

  /** Header row = column labels plus the hidden state column at the end. */
  function headerValues(columns) {
    return columns.map(function (col) { return col.label; }).concat([CONFIG.STATE_COLUMN_HEADER]);
  }

  function writeHeader(sheet, columns) {
    var headers = headerValues(columns);
    if (sheet.getMaxColumns() < headers.length) {
      sheet.insertColumnsAfter(sheet.getMaxColumns(), headers.length - sheet.getMaxColumns());
    }
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
    sheet.setFrozenRows(1);
    sheet.getRange(1, 1, 1, columns.length)
      .setFontWeight('bold')
      .setBackground('#f1f3f4')
      .setVerticalAlignment('middle');
    sheet.hideColumns(headers.length);
  }

  /**
   * Reads the grid, matching existing columns by their header label.
   *
   * Matching on labels rather than position means a sync survives someone
   * reordering columns, and picks up new custom fields without wiping data.
   *
   * @return {{rows: Array<{rowIndex:number, values:Array, state:?Object, blank:boolean}>, header:Array<string>}}
   */
  function readGrid(sheet, columns) {
    var lastRow = sheet.getLastRow();
    var lastCol = Math.max(sheet.getLastColumn(), 1);
    var header = lastRow >= 1
      ? sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(String)
      : [];

    var indexByLabel = {};
    header.forEach(function (label, i) {
      if (indexByLabel[label] === undefined) indexByLabel[label] = i;
    });
    var stateIndex = indexByLabel[CONFIG.STATE_COLUMN_HEADER];

    if (lastRow < 2) return { rows: [], header: header };

    var raw = sheet.getRange(2, 1, lastRow - 1, lastCol).getValues();
    var rows = raw.map(function (rawRow, i) {
      var values = columns.map(function (col) {
        var idx = indexByLabel[col.label];
        return idx === undefined ? '' : rawRow[idx];
      });
      var blank = values.every(function (v) {
        return v === '' || v === null || v === undefined;
      });
      return {
        rowIndex: i + 2,
        values: values,
        state: stateIndex === undefined ? null : RowState.deserialize(rawRow[stateIndex]),
        blank: blank
      };
    });
    return { rows: rows, header: header };
  }

  /**
   * Writes rows starting at row 2 and clears anything below.
   * @param {Array<{values:Array, state:Object}>} rows
   */
  function writeGrid(sheet, columns, rows) {
    var width = columns.length + 1;

    if (sheet.getMaxColumns() < width) {
      sheet.insertColumnsAfter(sheet.getMaxColumns(), width - sheet.getMaxColumns());
    }
    if (rows.length > 0 && sheet.getMaxRows() < rows.length + 1) {
      sheet.insertRowsAfter(sheet.getMaxRows(), rows.length + 1 - sheet.getMaxRows());
    }

    if (rows.length > 0) {
      var payload = rows.map(function (row) {
        return row.values.concat([RowState.serialize(row.state || {})]);
      });
      sheet.getRange(2, 1, payload.length, width).setValues(payload);
    }

    var lastRow = sheet.getLastRow();
    var firstStale = rows.length + 2;
    if (lastRow >= firstStale) {
      sheet.getRange(firstStale, 1, lastRow - firstStale + 1, width).clearContent();
    }
  }

  /** Guarantees there is at least one body row to format or clear. */
  function ensureBodyRow(sheet) {
    if (sheet.getMaxRows() < 2) sheet.insertRowsAfter(1, 1);
    return sheet.getMaxRows() - 1;
  }

  /** Applies formats, widths and validation that make the sheet usable. */
  function applyFormatting(sheet, columns, ctx) {
    ctx = ctx || {};
    var rowCount = ensureBodyRow(sheet);

    columns.forEach(function (col, i) {
      var columnIndex = i + 1;
      var range = sheet.getRange(2, columnIndex, rowCount, 1);

      if (col.width) sheet.setColumnWidth(columnIndex, col.width);

      if (isDateColumn(col)) {
        range.setNumberFormat('yyyy-mm-dd');
      } else if (col.key === 'time_estimate' || col.key === 'time_spent') {
        range.setNumberFormat('0.00');
      } else if (col.fieldType === 'currency') {
        range.setNumberFormat('#,##0.00');
      } else if (col.fieldType === 'checkbox') {
        range.insertCheckboxes();
      }

      if (col.key === 'status' && ctx.statuses && ctx.statuses.length) {
        setDropdown(range, ctx.statuses.map(function (s) { return FieldCodec.titleCase(s.status); }));
      } else if (col.key === 'priority') {
        setDropdown(range, PRIORITIES.map(function (p) { return p.name; }));
      } else if (col.fieldType === 'drop_down') {
        var options = (col.typeConfig.options || []).map(function (o) {
          return o.name !== undefined ? o.name : o.label;
        }).filter(Boolean);
        if (options.length) setDropdown(range, options);
      }

      if (col.readOnly) {
        sheet.getRange(1, columnIndex).setFontColor('#5f6368').setFontStyle('italic');
      }
    });

    sheet.getRange(2, 1, rowCount, columns.length).setVerticalAlignment('top');
  }

  function isDateColumn(col) {
    return col.key === 'due_date' || col.key === 'start_date' ||
      col.key === 'date_created' || col.key === 'date_updated' ||
      col.fieldType === 'date';
  }

  function setDropdown(range, values) {
    if (!values.length) return;
    var rule = SpreadsheetApp.newDataValidation()
      .requireValueInList(values, true)
      .setAllowInvalid(true)
      .build();
    range.setDataValidation(rule);
  }

  /** Highlights rows where the sheet and ClickUp disagreed. */
  function flagConflicts(sheet, columns, conflictCells) {
    if (!conflictCells.length) return;
    var note = 'Changed in both ClickUp and this sheet during the same sync. ' +
      'The conflict policy for this sync decided the winner.';
    conflictCells.forEach(function (cell) {
      sheet.getRange(cell.rowIndex, cell.columnIndex)
        .setBackground('#fff3cd')
        .setNote(note);
    });
  }

  function clearConflictFlags(sheet, columns) {
    var rowCount = ensureBodyRow(sheet);
    var range = sheet.getRange(2, 1, rowCount, columns.length);
    range.setBackground(null);
    range.clearNote();
  }

  return {
    getOrCreateSheet: getOrCreateSheet,
    ensureBodyRow: ensureBodyRow,
    uniqueSheetName: uniqueSheetName,
    headerValues: headerValues,
    writeHeader: writeHeader,
    readGrid: readGrid,
    writeGrid: writeGrid,
    applyFormatting: applyFormatting,
    flagConflicts: flagConflicts,
    clearConflictFlags: clearConflictFlags
  };
})();
