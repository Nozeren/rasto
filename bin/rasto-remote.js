#!/usr/bin/env node
/**
 * The old name of the `rasto` command (bin/rasto.js), kept so scripts and docs that use it go on working. The one
 * difference: here `stop` stops the recording, as it always did (`rasto stop` quits Rasto; `rasto stop-recording`).
 */
process.env.RASTO_CLI_LEGACY_NAME = '1';
require('./rasto.js');
