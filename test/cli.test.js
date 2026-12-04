"use strict";
const assert = require("node:assert/strict");
const { test } = require("node:test");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const root = path.resolve(__dirname, "..");

function run(bin, args, cwd) {
  const result = spawnSync(process.execPath, [path.join(root, "bin", bin), ...args], {
    cwd, encoding: "utf8", timeout: 30000,
  });
  assert.equal(result.status, 0, result.stderr || String(result.error));
  return result.stdout;
}

test("both CLI help commands work outside a Sequelize application", () => {
  for (const bin of ["make.js", "undo.js"]) {
    assert.match(run(bin, ["--help"], os.tmpdir()), /Usage:/);
  }
});

test("CLI handles null defaults and reports field errors without advancing the snapshot", () => {
  const fixture = fs.mkdtempSync(path.join(root, ".fixture-"));
  const models = path.join(fixture, "models");
  const migrations = path.join(fixture, "migrations");
  const source = `
    const Sequelize = require("sequelize");
    const sequelize = new Sequelize("postgres://test:test@localhost/test", { logging: false });
    const Staff = sequelize.define("staff", {
      nickname: { type: Sequelize.STRING, field: "display_name", defaultValue: null }
    });
    module.exports = { sequelize, Sequelize, Staff };
  `;
  try {
    fs.mkdirSync(models);
    fs.writeFileSync(path.join(fixture, "package.json"), "{}");
    const modelFile = path.join(models, "index.js");
    fs.writeFileSync(modelFile, source);
    const args = ["--cwd", fixture, "--name", "staff_defaults"];
    assert.match(run("make.js", [...args, "--preview"], os.tmpdir()), /"defaultValue":null/);
    assert.match(run("make.js", args, os.tmpdir()), /Created transactional migration/);
    assert.match(run("make.js", args, os.tmpdir()), /No changes found/);
    const snapshotPath = path.join(migrations, "_current.json");
    const snapshot = fs.readFileSync(snapshotPath, "utf8");
    const files = fs.readdirSync(migrations);
    fs.writeFileSync(modelFile, source + '\nStaff.rawAttributes.nickname.type = null;');
    for (const options of [args, [...args, "--preview"]]) {
      const result = spawnSync(process.execPath, [path.join(root, "bin", "make.js"), ...options], {
        cwd: os.tmpdir(), encoding: "utf8", timeout: 30000,
      });
      assert.equal(result.status, 1, result.stderr || String(result.error));
      assert.match(result.stderr, /model "Staff", table "staffs", attribute "nickname", field "display_name", property "type"/);
      assert.match(result.stderr, /Column type is null; set a Sequelize data type/);
      assert.equal(fs.readFileSync(snapshotPath, "utf8"), snapshot);
      assert.deepEqual(fs.readdirSync(migrations), files);
    }
  } finally {
    fs.rmSync(fixture, { recursive: true, force: true });
  }
});

test("standalone CLI previews, generates, and reuses a snapshot with consumer paths", () => {
  const fixture = fs.mkdtempSync(path.join(root, ".fixture-"));
  try {
    fs.mkdirSync(path.join(fixture, "models"));
    fs.writeFileSync(path.join(fixture, "package.json"), '{}');
    const modelSource = (type, nullable) => `
      const Sequelize = require('sequelize');
      const sequelize = new Sequelize('postgres://test:test@localhost/test', {logging:false});
      const Staff = sequelize.define('staff', {
        state: {type: Sequelize.ENUM('pending', "owner's"), allowNull: false},
        code: {type: Sequelize.${type}, allowNull: ${nullable}}
      });
      module.exports = {sequelize, Sequelize, Staff};
    `;
    fs.writeFileSync(path.join(fixture, "models", "index.js"), modelSource("STRING", false));
    const args = ["--cwd", fixture, "--name", "create_staff"];
    assert.match(run("make.js", [...args, "--preview"], os.tmpdir()), /createTable/);
    assert.equal(fs.existsSync(path.join(fixture, "migrations", "_current.json")), false);
    assert.match(run("make.js", args, os.tmpdir()), /Created transactional migration/);
    assert.match(run("make.js", args, os.tmpdir()), /No changes found/);
    fs.writeFileSync(path.join(fixture, "models", "index.js"), modelSource("INTEGER", true));
    const preview = run("make.js", [...args, "--preview"], os.tmpdir());
    assert.match(preview, /fn: "changeExistingColumn"/);
    assert.match(preview, /Sequelize.INTEGER/);
  } finally {
    fs.rmSync(fixture, { recursive: true, force: true });
  }
});

test("CLI generates executable expression indexes and restores them from its saved snapshot", async () => {
  const Sequelize = require("sequelize");
  const sequelize = new Sequelize("postgres://test:test@localhost/test", { logging: false });
  const qi = sequelize.getQueryInterface();
  const generator = qi.queryGenerator || qi.QueryGenerator;
  const fixture = fs.mkdtempSync(path.join(root, ".fixture-"));
  const models = path.join(fixture, "models");
  const migrations = path.join(fixture, "migrations");
  const sql = `lower("email" || E'O''Brien\\\\path')`;
  const writeModel = (fn) => fs.writeFileSync(path.join(models, "index.js"), `
    const Sequelize = require("sequelize");
    const sequelize = new Sequelize("postgres://test:test@localhost/test", { logging: false });
    const Item = sequelize.define("item", { email: Sequelize.STRING, tenant_id: Sequelize.INTEGER }, {
      timestamps: false,
      indexes: [{ name: "items_expression_unique", unique: true, using: "btree", fields: [
        "tenant_id", Sequelize.literal(${JSON.stringify(sql)}),
        Sequelize.fn(${JSON.stringify(fn)}, Sequelize.fn("trim", Sequelize.col("email")))
      ] }]
    });
    module.exports = { sequelize, Sequelize, Item };
  `);
  try {
    fs.mkdirSync(models);
    fs.writeFileSync(path.join(fixture, "package.json"), "{}");
    const args = ["--cwd", fixture, "--name", "expressions"];
    writeModel("lower");
    assert.match(run("make.js", args, os.tmpdir()), /Created transactional migration/);
    assert.match(run("make.js", args, os.tmpdir()), /No changes found/);
    writeModel("upper");
    assert.match(run("make.js", args, os.tmpdir()), /Created transactional migration/);
    const generatedSql = [];
    const transaction = {};
    const db = {
      sequelize: { transaction: (callback) => callback(transaction) },
      async createTable(table, attributes, options) { assert.equal(options.transaction, transaction); },
      async addIndex(table, fields, options) {
        assert.equal(options.transaction, transaction);
        generatedSql.push(generator.addIndexQuery(table, fields, { ...options }));
      },
      async removeIndex(table, name, options) {
        assert.equal(name, "items_expression_unique");
        assert.equal(options.transaction, transaction);
      },
    };
    await require(path.join(migrations, "1-expressions.js")).up(db);
    const change = require(path.join(migrations, "2-expressions.js"));
    await change.up(db);
    await change.down(db);
    assert.equal(generatedSql.length, 3);
    for (const statement of generatedSql) {
      assert.match(statement, /^CREATE UNIQUE INDEX "items_expression_unique" ON "items" USING btree/);
      assert.ok(statement.includes(sql));
    }
    assert.match(generatedSql[0], /lower\(trim\("email"\)\)/);
    assert.match(generatedSql[1], /upper\(trim\("email"\)\)/);
    assert.match(generatedSql[2], /lower\(trim\("email"\)\)/);
  } finally {
    await sequelize.close();
    fs.rmSync(fixture, { recursive: true, force: true });
  }
});
