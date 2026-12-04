"use strict";

module.exports = function columnError(error, context) {
  const details = Object.entries(context)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => `${key} ${JSON.stringify(value)}`)
    .join(", ");
  return new Error(`Cannot generate migration for ${details}: ${error.message}`, { cause: error });
};
