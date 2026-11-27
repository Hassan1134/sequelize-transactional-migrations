"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { runInNewContext } = require("node:vm");
const Sequelize = require("sequelize");
const { reverseModels } = require("../lib/vendor/migrate");
const { renderMigration } = require("../lib/make-migration");

const sequelize = new Sequelize("postgres://test:test@localhost/test", { logging: false });
const queryInterface = sequelize.getQueryInterface();
const generator = queryInterface.queryGenerator || queryInterface.QueryGenerator;
const jsonClone = (value) => JSON.parse(JSON.stringify(value));
const escapedSql = `lower("email" || E'O''Brien\\\\path\\n') /* "quoted"\nline \u2028 \u2029 */`;

function indexes() {
  return [{
    name: "items_mixed_unique", unique: true, using: "btree",
    where: { active: true },
    fields: [
      "tenant_id",
      Sequelize.literal(escapedSql),
      Sequelize.fn("lower", Sequelize.fn("coalesce", Sequelize.col("email"), Sequelize.literal("''"))),
      Sequelize.col("code"),
      { name: "email", order: "DESC", collate: "C", operator: "text_pattern_ops", length: 12 },
    ],
  }, {
    name: "items_plain_idx", fields: ["code", { attribute: "email", order: "ASC" }],
  }];
}

function tables(modelIndexes = indexes()) {
  const Item = sequelize.define("item", {
    tenant_id: Sequelize.INTEGER, email: Sequelize.STRING, code: Sequelize.STRING, active: Sequelize.BOOLEAN,
  }, { timestamps: false, indexes: modelIndexes });
  return reverseModels({ sequelize }, { Item });
}

function load(previous, current) {
  const source = renderMigration(previous, current, { revision: 1 });
  const context = { require, module: { exports: {} } };
  runInNewContext(source, context);
  return { source, migration: context.module.exports };
}

// Execute generated commands without connecting; use the installed supported
// Sequelize peer's real PostgreSQL query generator to validate expression objects.
function database(failAt = -1) {
  const calls = [];
  const events = [];
  let active;
  const db = {
    sequelize: {
      async transaction(callback) {
        active = {};
        events.push("begin");
        try {
          await callback(active);
          events.push("commit");
        } catch (error) {
          events.push("rollback");
          throw error;
        } finally {
          active = null;
        }
      },
    },
  };
  for (const method of ["createTable", "dropTable", "addIndex", "removeIndex"]) {
    db[method] = async (...args) => {
      assert.ok(active);
      assert.equal(args.at(-1).transaction, active);
      const call = { method, args, fields: method === "addIndex" ? jsonClone(args[1]) : undefined };
      calls.push(call);
      events.push(method);
      if (calls.length === failAt) throw new Error("index failure");
      if (method === "addIndex") {
        call.sql = generator.addIndexQuery(args[0], args[1], { ...args[2] });
      }
    };
  }
  return { queryInterface: db, calls, events };
}

for (const [name, clone] of [["model expressions", (value) => value],
  ["JSON snapshot", jsonClone], ["structured clone", structuredClone]]) {
  test(`mixed indexes compile and generate UNIQUE SQL from ${name}`, async () => {
    const current = clone(tables());
    const { source, migration } = load({}, current);
    assert.match(source, /Sequelize\.literal\(/);
    assert.match(source, /Sequelize\.fn\("lower",Sequelize\.fn\("coalesce",Sequelize\.col\("email"\)/);
    const db = database();
    await migration.up(db.queryInterface);
    assert.deepEqual(db.events, ["begin", "createTable", "addIndex", "addIndex", "commit"]);
    const [mixed, plain] = db.calls.filter((call) => call.method === "addIndex");
    assert.equal(mixed.sql, generator.addIndexQuery("items", indexes()[0].fields, { ...indexes()[0] }));
    assert.match(mixed.sql, /^CREATE UNIQUE INDEX "items_mixed_unique" ON "items" USING btree/);
    assert.ok(mixed.sql.includes(escapedSql), "SQL escaping must survive source evaluation exactly");
    assert.match(mixed.sql, /lower\(coalesce\("email", ''\)\)/);
    // Sequelize 5 ignores field-level operators; the descriptor is preserved below.
    assert.match(mixed.sql, /"email" COLLATE "C" (?:text_pattern_ops )?DESC/);
    assert.match(mixed.sql, /WHERE "active" = true/);
    assert.equal(mixed.args[1][1].val, escapedSql);
    assert.equal(mixed.args[1][2].args[0].args[0].constructor, Sequelize.col("email").constructor);
    assert.equal(mixed.args[1][3].constructor, Sequelize.col("code").constructor);
    assert.deepEqual(jsonClone(mixed.args[1][4]), indexes()[0].fields[4]);
    assert.equal(mixed.args[2].unique, true);
    assert.equal(mixed.args[2].using, "btree");
    assert.match(plain.sql, /^CREATE INDEX "items_plain_idx"/);
    assert.deepEqual(plain.fields, indexes()[1].fields);
    const down = database();
    await migration.down(down.queryInterface);
    assert.deepEqual(down.events, ["begin", "dropTable", "commit"]);
  });
}

test("snapshot round-trips do not create spurious index changes", () => {
  const current = tables();
  assert.equal(renderMigration(jsonClone(current), current, { revision: 2 }), null);
});

test("expression options and nested function arguments serialize recursively", async () => {
  const current = tables([{
    name: "items_option_idx", unique: true,
    fields: [Sequelize.fn("coalesce", Sequelize.col("email"), "owner's\\path\n\"quoted\"")],
    where: Sequelize.literal('"active" = true'),
  }]);
  const { migration } = load({}, jsonClone(current));
  const db = database();
  await migration.up(db.queryInterface);
  const index = db.calls.find((call) => call.method === "addIndex");
  assert.equal(index.args[2].where.constructor, Sequelize.literal("").constructor);
  assert.equal(index.args[1][0].args[1], "owner's\\path\n\"quoted\"");
  assert.match(index.sql, /^CREATE UNIQUE INDEX/);
  assert.match(index.sql, /WHERE "active" = true/);
});

test("index additions and removals restore executable snapshot expressions in either direction", async () => {
  const indexed = jsonClone(tables());
  const empty = jsonClone(indexed);
  empty.items.indexes = {};
  for (const [previous, current, direction] of [[empty, indexed, "up"], [indexed, empty, "down"]]) {
    const { migration } = load(previous, current);
    const added = database();
    await migration[direction](added.queryInterface);
    assert.deepEqual(added.calls.map((call) => call.method), ["addIndex", "addIndex"]);
    assert.match(added.calls.find((call) => call.args[2].unique).sql, /^CREATE UNIQUE INDEX/);
    const removed = database();
    await migration[direction === "up" ? "down" : "up"](removed.queryInterface);
    assert.deepEqual(removed.calls.map((call) => [call.method, call.args[1]]).sort(), [
      ["removeIndex", "items_mixed_unique"], ["removeIndex", "items_plain_idx"],
    ]);
  }
});

for (const stableKey of [false, true]) {
  test(`index changes replace expressions and options transactionally (${stableKey ? "stable" : "hashed"} key)`, async () => {
    const previous = jsonClone(tables());
    const changed = indexes();
    changed[0].fields[2] = Sequelize.fn("upper", Sequelize.col("email"));
    changed[0].unique = false;
    const current = jsonClone(tables(changed));
    if (stableKey) {
      previous.items.indexes = { mixed: Object.values(previous.items.indexes)[0] };
      current.items.indexes = { mixed: Object.values(current.items.indexes)[0] };
    }
    const { migration } = load(previous, current);
    for (const direction of ["up", "down"]) {
      const db = database();
      await migration[direction](db.queryInterface);
      assert.deepEqual(db.events, ["begin", "removeIndex", "addIndex", "commit"]);
      assert.equal(db.calls[0].args[1], "items_mixed_unique");
      assert.equal(db.calls[1].args[2].unique, direction === "down");
      assert.match(db.calls[1].sql, direction === "up" ? /upper\("email"\)/ : /lower\(coalesce/);
      const failure = database(2);
      await assert.rejects(migration[direction](failure.queryInterface), /index failure/);
      assert.deepEqual(failure.events, ["begin", "removeIndex", "addIndex", "rollback"]);
    }
  });
}

test("field descriptors with expression-like keys remain ordinary objects", async () => {
  const current = tables([{
    name: "items_descriptor_idx", fields: [
      { name: "email", val: "ordinary", order: "DESC" },
      { name: "code", col: "ordinary", order: "ASC" },
      { name: "tenant_id", fn: "ordinary", args: [], length: 10 },
    ],
  }]);
  const { migration } = load({}, jsonClone(current));
  const db = database();
  await migration.up(db.queryInterface);
  const added = db.calls.find((call) => call.method === "addIndex");
  assert.deepEqual(jsonClone(added.args[1]), Object.values(current.items.indexes)[0].fields);
  assert.match(added.sql, /\("email" DESC, "code" ASC, "tenant_id"\)/);
});
