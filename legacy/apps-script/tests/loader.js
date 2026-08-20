/**
 * Loads the Apps Script source files that contain no Apps Script services
 * into this process's global scope, so their logic can be unit tested.
 *
 * Indirect eval runs the code in global scope, which is how Apps Script
 * treats each .gs file — `var Foo = (function(){...})()` becomes a global.
 */
const fs = require('fs');
const path = require('path');

const PURE_SOURCES = ['Config.js', 'Schema.js', 'FieldCodec.js', 'RowState.js'];

let loaded = false;

function load() {
  if (!loaded) {
    PURE_SOURCES.forEach((file) => {
      const code = fs.readFileSync(path.join(__dirname, '..', 'src', file), 'utf8');
      (0, eval)(code);
    });
    loaded = true;
  }
  return globalThis;
}

module.exports = { load, PURE_SOURCES };
