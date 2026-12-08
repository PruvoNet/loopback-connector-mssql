// Copyright IBM Corp. 2015,2019. All Rights Reserved.
// Node module: loopback-connector-mssql
// This file is licensed under the MIT License.
// License text available at https://opensource.org/licenses/MIT

'use strict';
// Real-database check, through a LoopBack model, that writes round to the column scale and a written NaN is refused.
// Same env as rollback-in-flight.js; skipped when MSSQL_HOST is unset.
const {describe, it, before, after} = require('node:test');
const assert = require('node:assert');
const {promisify} = require('node:util');
const {DataSource} = require('loopback-datasource-juggler');

const host = process.env.MSSQL_HOST;
const settings = host && {
  host,
  port: Number(process.env.MSSQL_PORT || 1433),
  user: process.env.MSSQL_USER || 'sa',
  password: process.env.MSSQL_PASSWORD,
  database: process.env.MSSQL_DATABASE || 'master',
  options: {trustServerCertificate: true, enableArithAbort: true},
};
const table = 'column_scale_' + process.pid;

describe('writes through a model with DECIMAL and MONEY columns', {skip: !settings && 'MSSQL_HOST not set'}, () => {
  let ds, Price;

  before(async () => {
    ds = new DataSource(require('../../lib/mssql'), settings);
    Price = ds.define('Price', {
      id: {type: Number, id: true, generated: true},
      amount: {type: Number, mssql: {dataType: 'decimal(16, 2)'}},
      money: {type: Number, mssql: {dataType: 'money'}},
      count: {type: Number, mssql: {dataType: 'int'}},
      ratio: {type: Number, mssql: {dataType: 'real'}},
    }, {mssql: {table}});
    await promisify(ds.automigrate.bind(ds))('Price');
  });

  after(async () => {
    if (!ds) {
      return;
    }
    try {
      await promisify(ds.connector.execute.bind(ds.connector))(`DROP TABLE IF EXISTS [dbo].[${table}]`, []);
    } finally {
      // An open datasource would keep the test process running.
      await promisify(ds.disconnect.bind(ds))();
    }
  });

  it('stores 1.005 as 1.01 on create and 2.675 as 2.68 on update', async () => {
    const created = await Price.create({amount: 1.005, money: 1.00005});
    const stored = await Price.findById(created.id);
    assert.deepStrictEqual([stored.amount, stored.money], [1.01, 1.0001]);
    await Price.updateAll({id: created.id}, {amount: 2.675});
    assert.strictEqual((await Price.findById(created.id)).amount, 2.68);
  });

  it('stores 114.6 in an INT column as 115, where SQL Server alone would truncate it to 114', async () => {
    const created = await Price.create({count: 114.6});
    assert.strictEqual((await Price.findById(created.id)).count, 115);
  });

  it('finds a REAL value by equality and IN, as it did when every fraction was bound as REAL', async () => {
    const created = await Price.create({ratio: 0.1});
    const byEquality = await Price.find({where: {ratio: 0.1}});
    const byIn = await Price.find({where: {ratio: {inq: [0.1, 0.2]}}});
    assert.deepStrictEqual([byEquality.map((p) => p.id), byIn.map((p) => p.id)], [[created.id], [created.id]]);
  });

  it('finds the row by its exact value in a WHERE filter', async () => {
    const created = await Price.create({amount: 131072.01});
    assert.strictEqual(await Price.count({id: created.id, amount: 131072.01}), 1);
  });

  it('refuses NaN instead of storing NULL', async () => {
    await assert.rejects(Price.updateAll({amount: 1.01}, {amount: NaN}), /is NaN, which is not a number SQL Server/);
    await assert.rejects(Price.create({amount: NaN}), /is NaN, which is not a number SQL Server/);
  });

  it('matches no row with a NaN in a filter, as before, instead of failing', async () => {
    const created = await Price.create({amount: 7.77});
    assert.deepStrictEqual((await Price.find({where: {amount: NaN}})).map((p) => p.id), []);
    assert.strictEqual(await Price.count({amount: {neq: NaN}}), 0);
    assert.deepStrictEqual((await Price.find({where: {amount: {inq: [NaN, 7.77]}}})).map((p) => p.id), [created.id]);
  });
});
