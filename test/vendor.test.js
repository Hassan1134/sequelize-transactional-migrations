"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const Sequelize = require("sequelize");
const { reverseModels } = require("../lib/vendor/migrate");
const { renderMigration } = require("../lib/make-migration");
const { runInNewContext } = require("node:vm");

test("null defaults generate executable migrations and remain stable in snapshots", async () => {
  const sequelize = new Sequelize("postgres://test:test@localhost/test", { logging: false });
  try {
    const Item = sequelize.define("item", {
      nickname: { type: Sequelize.STRING, defaultValue: null, field: "display_name" },
    }, { timestamps: false });
    const tables = reverseModels({ sequelize }, { Item });
    assert.deepEqual(tables.items.schema.nickname.defaultValue, { value: null });
    const context = { require, module: { exports: {} } };
    runInNewContext(renderMigration({}, tables, { revision: 1 }), context);
    let created = false;
    await context.module.exports.up({
      sequelize: { transaction: (callback) => callback({}) },
      async createTable(table, attributes) {
        created = true;
        assert.equal(attributes.nickname.defaultValue, null);
      },
    });
    assert.equal(created, true);
    assert.equal(renderMigration(JSON.parse(JSON.stringify(tables)), tables, { revision: 2 }), null);
  } finally {
    await sequelize.close();
  }
});

test("column processing failures identify the model, table, attribute, field and property", () => {
  const cause = new TypeError("Cannot read properties of null (reading 'constructor')");
  const brokenDefault = Object.defineProperty({}, "constructor", {
    get() { throw cause; },
  });
  const Item = {
    tableName: "items",
    rawAttributes: {
      nickname: { type: Sequelize.STRING(), field: "display_name", defaultValue: brokenDefault },
    },
    options: { indexes: [] },
  };
  assert.throws(() => reverseModels({}, { Item }), (error) => {
    assert.equal(error.cause, cause);
    assert.match(error.message, /model "Item", table "items", attribute "nickname", field "display_name", property "defaultValue"/);
    assert.ok(error.message.endsWith(cause.message));
    return true;
  });
});

test("invalid column types and enums report their field", () => {
  for (const type of [null, { key: "ENUM", options: {} }]) {
    const Item = {
      tableName: "items", rawAttributes: { state: { type } }, options: { indexes: [] },
    };
    assert.throws(() => reverseModels({}, { Item }), (error) => {
      assert.match(error.message, /model "Item", table "items", attribute "state", field "state", property "type"/);
      assert.ok(error.cause instanceof Error);
      if (type === null) assert.match(error.message, /Column type is null; set a Sequelize data type/);
      return true;
    });
  }
});

test("definition rendering failures identify the column and property in either direction", () => {
  const old = { items: { tableName: "items", schema: {}, indexes: {} } };
  const next = structuredClone(old);
  next.items.schema.nickname = {
    seqType: "Sequelize.STRING", field: "display_name", defaultValue: { value: 1n },
  };
  for (const [previous, current] of [[{}, next], [old, next], [next, old]]) {
    assert.throws(() => renderMigration(previous, current, { revision: 1 }), (error) => {
      assert.match(error.message, /table "items", attribute "nickname", field "display_name", property "defaultValue"/);
      assert.match(error.message, /BigInt/);
      assert.ok(error.cause instanceof TypeError);
      return true;
    });
  }
});

test("generator preserves PostgreSQL ARRAY element types and index options", () => {
  const sequelize = new Sequelize("postgres://test:test@localhost/test", { logging: false });
  const Item = sequelize.define("item", {
    tags: { type: Sequelize.ARRAY(Sequelize.UUID) },
    code: { type: Sequelize.STRING(40) },
  }, { indexes: [{ fields: ["code"], name: "items_code_idx", unique: true, using: "btree" }] });
  const tables = reverseModels({ sequelize }, { Item });
  const table = tables[Item.tableName];
  assert.equal(table.schema.tags.seqType, "Sequelize.ARRAY(Sequelize.UUID)");
  const index = Object.values(table.indexes)[0];
  assert.equal(index.options.unique, true);
  assert.equal(index.options.using, "btree");
  assert.equal(index.options.name, "items_code_idx");
  assert.deepEqual(index.fields, ["code"]);
});

test("changing an index option emits remove and add with the new options", () => {
  const before = { items: {
    tableName: "items", schema: { code: { seqType: "Sequelize.STRING" } },
    indexes: { old: { fields: ["code"], options: { name: "items_code_idx" } } },
  } };
  const after = structuredClone(before);
  after.items.indexes = {
    next: { fields: ["code"], options: { name: "items_code_idx", unique: true, using: "btree" } },
  };
  const migration = renderMigration(before, after, { revision: 1 });
  assert.match(migration, /fn: "removeIndex"/);
  assert.match(migration, /fn: "removeIndex", params: \[\s*"items",\s*"items_code_idx"/);
  assert.match(migration, /fn: "addIndex"/);
  assert.match(migration, /"unique":true/);
  assert.match(migration, /"using":"btree"/);
});
