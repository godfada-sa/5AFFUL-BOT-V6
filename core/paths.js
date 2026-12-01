// Where the bot keeps its saved data. SAFFUL_DATA can point somewhere else (the tests use a temporary folder).
const path = require('path');

const ROOT = path.join(__dirname, '..');
const DATA = process.env.SAFFUL_DATA ? path.resolve(process.env.SAFFUL_DATA) : path.join(ROOT, 'data');

module.exports = { ROOT, DATA };
