// Copyright IBM Corp. 2015,2019. All Rights Reserved.
// Node module: loopback-connector-mssql
// This file is licensed under the MIT License.
// License text available at https://opensource.org/licenses/MIT

'use strict';
// Real-database check that a fractional parameter keeps its cents in a DECIMAL column. A 32-bit Real holds
// 131072.01 as 131072.015625, which DECIMAL(16,2) stores as 131072.02.
// Same env as rollback-in-flight.js; skipped when MSSQL_HOST is unset.
const {describe, it, before, after} = require('node:test');
const assert = require('node:assert');
const {promisify} = require('node:util');
const mssql = require('mssql');
const {MsSQL} = require('../../lib/mssql');

const host = process.env.MSSQL_HOST;
const config = host && {
  server: host,
  port: Number(process.env.MSSQL_PORT || 1433),
  user: process.env.MSSQL_USER || 'sa',
  password: process.env.MSSQL_PASSWORD,
  database: process.env.MSSQL_DATABASE || 'master',
  requestTimeout: 30000,
  options: {trustServerCertificate: true, enableArithAbort: true},
};

// One batch, so the table variable lives exactly as long as the statement. The connector's placeholder is `(?)`,
// which it replaces brackets included, hence `((?))`.
const ROUND_TRIP = 'DECLARE @t TABLE (amount DECIMAL(16,2)); INSERT INTO @t (amount) VALUES ((?)); SELECT amount FROM @t';

describe('fractional parameters in a DECIMAL(16,2) column', {skip: !config && 'MSSQL_HOST not set'}, () => {
  let pool, execute;

  before(async () => {
    pool = await new mssql.ConnectionPool(config).connect();
    const connector = {client: pool};
    execute = promisify((sql, params, callback) =>
      MsSQL.prototype.executeSQL.call(connector, sql, params, {}, callback));
  });

  after(async () => {
    if (pool) {
      await pool.close();
    }
  });

  for (const amount of [131072.01, 999999.99, 12345678.91, -131072.01]) {
    it(`stores ${amount} as ${amount}`, async () => {
      const rows = await execute(ROUND_TRIP, [amount]);
      assert.strictEqual(rows[0].amount, amount);
    });
  }

  it('stores 131072.01 in a MONEY column as 131072.01', async () => {
    const sql = 'DECLARE @t TABLE (amount MONEY); INSERT INTO @t (amount) VALUES ((?)); SELECT amount FROM @t';
    const rows = await execute(sql, [131072.01]);
    assert.strictEqual(rows[0].amount, 131072.01);
  });

  // A Real parameter is 131072.015625 for both cents, so the old binding also matched the row of the other cent.
  it('finds a row by its own cents and not by the next cent', async () => {
    const sql = 'DECLARE @t TABLE (amount DECIMAL(16,2)); INSERT INTO @t (amount) VALUES (131072.02); ' +
      'SELECT COUNT(*) AS n FROM @t WHERE amount = (?)';
    assert.strictEqual((await execute(sql, [131072.02]))[0].n, 1);
    assert.strictEqual((await execute(sql, [131072.01]))[0].n, 0);
  });

  it('finds a stored 0.30 by 0.1 + 0.2', async () => {
    const sql = 'DECLARE @t TABLE (amount DECIMAL(16,2)); INSERT INTO @t (amount) VALUES (0.30); ' +
      'SELECT COUNT(*) AS n FROM @t WHERE amount = (?)';
    assert.strictEqual((await execute(sql, [0.1 + 0.2]))[0].n, 1);
  });

  it('stores 1.15 * 100 in an INT column as 115', async () => {
    const sql = 'DECLARE @t TABLE (n INT); INSERT INTO @t (n) VALUES ((?)); SELECT n FROM @t';
    assert.strictEqual((await execute(sql, [1.15 * 100]))[0].n, 115);
  });

  it('keeps a near-integer a float in arithmetic: (?) / 2 gives 1.5 for 2.9999999999999996', async () => {
    assert.strictEqual((await execute('SELECT (?) / 2 AS n', [2.9999999999999996]))[0].n, 1.5);
  });

  it('binds a NaN in raw SQL as NULL, as before', async () => {
    assert.strictEqual((await execute(ROUND_TRIP, [NaN]))[0].amount, null);
  });

  it('refuses Infinity', async () => {
    await assert.rejects(execute(ROUND_TRIP, [Infinity]), /parameter 1 is Infinity/);
  });

  it('would store 131072.02 from a 32-bit Real', async () => {
    const result = await new mssql.Request(pool).input('amount', mssql.Real, 131072.01)
      .query('DECLARE @t TABLE (amount DECIMAL(16,2)); INSERT INTO @t (amount) VALUES (@amount); SELECT amount FROM @t');
    assert.strictEqual(result.recordset[0].amount, 131072.02);
  });
});
