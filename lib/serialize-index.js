"use strict";

// structuredClone and JSON snapshots erase Sequelize expression prototypes.
// Match their complete data shapes so ordinary field descriptors stay objects.
function serializeIndex(value) {
  if (Array.isArray(value)) {
    return "[" + value.map((part) => serializeIndex(part) ?? "null").join(",") + "]";
  }
  if (value && typeof value === "object") {
    const keys = Object.keys(value);
    if (keys.length === 1 && keys[0] === "val" && typeof value.val === "string") {
      return "Sequelize.literal(" + JSON.stringify(value.val) + ")";
    }
    if (keys.length === 1 && keys[0] === "col" &&
        (typeof value.col === "string" || Array.isArray(value.col))) {
      return "Sequelize.col(" + serializeIndex(value.col) + ")";
    }
    if (keys.length === 2 && keys.includes("fn") && keys.includes("args") &&
        typeof value.fn === "string" && Array.isArray(value.args)) {
      return "Sequelize.fn(" + [JSON.stringify(value.fn),
        ...value.args.map((arg) => serializeIndex(arg) ?? "null")].join(",") + ")";
    }
    if (typeof value.toJSON === "function") return serializeIndex(value.toJSON());
    const properties = keys.flatMap((key) => {
      const serialized = serializeIndex(value[key]);
      return serialized === undefined ? [] : [JSON.stringify(key) + ":" + serialized];
    });
    return "{" + properties.join(",") + "}";
  }
  return JSON.stringify(value);
}

module.exports = serializeIndex;
