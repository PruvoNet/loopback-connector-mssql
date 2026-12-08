// Copyright IBM Corp. 2015,2019. All Rights Reserved.
// Node module: loopback-connector-mssql
// This file is licensed under the MIT License.
// License text available at https://opensource.org/licenses/MIT

'use strict';
// Runs with `node --test test/unit` and needs no database: the mssql request is stopped before the network.
const {describe, it, beforeEach, afterEach} = require('node:test');
const assert = require('node:assert');
const mssql = require('mssql');
const {MsSQL} = require('../../lib/mssql');

describe('executeSQL parameter types', function() {
  let inputs, original;
  beforeEach(function() {
    inputs = [];
    original = {input: mssql.Request.prototype.input, query: mssql.Request.prototype.query};
    mssql.Request.prototype.input = function(...args) {
      inputs.push(args);
      return this;
    };
    mssql.Request.prototype.query = function(sql, callback) {
      callback(null, {recordset: []});
    };
  });
  afterEach(function() {
    mssql.Request.prototype.input = original.input;
    mssql.Request.prototype.query = original.query;
  });

  const connector = () => ({client: new mssql.ConnectionPool({server: 'localhost', user: 'sa', password: 'x'})});
  const bind = (params) => {
    MsSQL.prototype.executeSQL.call(connector(), 'SELECT 1', params, {}, function() {});
    return inputs;
  };

  it('sends a fractional number as a 64-bit float, so 131072.01 keeps its cents', function() {
    assert.deepStrictEqual(bind([131072.01]), [['param1', mssql.Float, 131072.01]]);
  });

  it('sends a negative fraction as a 64-bit float', function() {
    assert.deepStrictEqual(bind([-131072.01]), [['param1', mssql.Float, -131072.01]]);
  });

  for (const bad of [Infinity, -Infinity]) {
    it(`refuses ${bad} and sends nothing`, async function() {
      const err = await new Promise((resolve) => {
        MsSQL.prototype.executeSQL.call(connector(), 'INSERT INTO t VALUES ((?), (?))', [1, bad], {}, resolve);
      });
      assert.match(err.message, new RegExp(`parameter 2 is ${bad}, which is not a number SQL Server can store`));
      assert.deepStrictEqual(inputs, []);
    });
  }

  it('binds a NaN as before, so the driver sends NULL and a filter on it matches no row', function() {
    assert.deepStrictEqual(bind([NaN]), [['param1', mssql.Float, NaN]]);
  });

  it('drops float noise: 0.1 + 0.2 is sent as 0.3', function() {
    assert.deepStrictEqual(bind([0.1 + 0.2, -(0.1 + 0.2)]), [
      ['param1', mssql.Float, 0.3],
      ['param2', mssql.Float, -0.3],
    ]);
  });

  it('sends a near-integer such as 1.15 * 100 as the float 115, not as an INT', function() {
    assert.deepStrictEqual(bind([1.15 * 100, 2.9999999999999996]), [
      ['param1', mssql.Float, 115],
      ['param2', mssql.Float, 3],
    ]);
  });

  it('keeps every fraction of up to 15 significant digits as it is', function() {
    const fractions = [131072.01, 0.87531, 1234567.891, 51.507351, 0.9999999999, 9999999999999.99, 5e-324];
    assert.deepStrictEqual(bind(fractions), fractions.map((value, i) => ['param' + (i + 1), mssql.Float, value]));
  });

  it('keeps whole numbers, large whole numbers and text as they were', function() {
    assert.deepStrictEqual(bind([42, 3000000000, 'abc']), [
      ['param1', 42],
      ['param2', mssql.BigInt, 3000000000],
      ['param3', 'abc'],
    ]);
  });
});
