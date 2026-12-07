// Copyright IBM Corp. 2015,2019. All Rights Reserved.
// Node module: loopback-connector-mssql
// This file is licensed under the MIT License.
// License text available at https://opensource.org/licenses/MIT

'use strict';
// Runs with `node --test test/unit` and needs no database: the data source never connects.
const {describe, it} = require('node:test');
const assert = require('node:assert');
const {DataSource} = require('loopback-datasource-juggler');

const ds = new DataSource(require('../../lib/mssql'), {lazyConnect: true});
ds.define('Price', {
  id: {type: Number, id: true},
  amount: {type: Number, mssql: {dataType: 'decimal(16, 2)'}},
  rate: {type: Number, mssql: {dataType: 'NUMERIC(16,5)'}},
  money: {type: Number, mssql: {dataType: 'money'}},
  scaled: {type: Number, mssql: {dataType: 'decimal', dataPrecision: 16, dataScale: 3}},
  whole: {type: Number, mssql: {dataType: 'decimal(10,0)'}},
  plain: {type: Number},
  ratio: {type: Number, mssql: {dataType: 'float'}},
  count: {type: Number, mssql: {dataType: 'int'}},
  big: {type: Number, mssql: {dataType: 'BIGINT'}},
  tiny: {type: Number, mssql: {dataType: 'tinyint'}},
  topLevelInt: {type: Number, dataType: 'int'},
  bracketed: {type: Number, mssql: {dataType: '[decimal](16,2)'}},
  dec: {type: Number, mssql: {dataType: 'dec(16, 2)'}},
  bare: {type: Number, mssql: {dataType: 'decimal'}},
  scaleOnly: {type: Number, mssql: {dataType: 'decimal', dataScale: 3}},
  conflicting: {type: Number, mssql: {dataType: 'decimal(16,2)', dataPrecision: 16, dataScale: 3}},
  withNull: {type: Number, mssql: {dataType: 'DECIMAL(16,2) NULL'}},
  smallMoney: {type: Number, mssql: {dataType: 'smallmoney'}},
  real: {type: Number, mssql: {dataType: 'real'}},
  float24: {type: Number, mssql: {dataType: 'FLOAT(24)'}},
  float53: {type: Number, mssql: {dataType: 'float(53)'}},
  threeArgs: {type: Number, mssql: {dataType: 'decimal(16,2,3)', dataPrecision: 16, dataScale: 3}},
  floatLength24: {type: Number, mssql: {dataType: 'float', dataLength: 24}},
  floatPropLength24: {type: Number, length: 24, mssql: {dataType: 'float'}},
  floatLength53: {type: Number, mssql: {dataType: 'float', dataLength: 53}},
  spaced: {type: Number, mssql: {dataType: 'decimal ( 16 , 2 )'}},
  wholeNumeric: {type: Number, mssql: {dataType: 'numeric(10)'}},
  badArgs: {type: Number, mssql: {dataType: 'decimal(16,2,x)', dataPrecision: 16, dataScale: 0}},
  emptyArgs: {type: Number, mssql: {dataType: 'decimal()', dataPrecision: 16, dataScale: 0}},
  unclosed: {type: Number, mssql: {dataType: 'decimal(16,2', dataPrecision: 16, dataScale: 0}},
  badInt: {type: Number, mssql: {dataType: 'int(x)'}},
  badFloat: {type: Number, length: 24, mssql: {dataType: 'float(x)'}},
});
const connector = ds.connector;
const written = (data) => connector.buildFields('Price', data).columnValues.map((value) => value.params[0]);

describe('writes round a fraction to the scale of its column', function() {
  it('rounds half away from zero on the decimal value: 1.005 is stored as 1.01, not 1.00', function() {
    const cases = [[1.005, 1.01], [2.675, 2.68], [-1.005, -1.01], [9.995, 10], [0.005, 0.01], [0.004, 0],
      [-0.004, 0], [0.1 + 0.2, 0.3], [123.456789, 123.46]];
    for (const [value, expected] of cases) {
      assert.deepStrictEqual(written({amount: value}), [expected], `amount ${value}`);
    }
  });

  it('reads the scale from NUMERIC, MONEY, SMALLMONEY, dataPrecision + dataScale and a scale of 0', function() {
    const data = {rate: 0.8709552238805971, money: 1.00005, smallMoney: 1.00005, scaled: 2.0005, whole: 2.5};
    assert.deepStrictEqual(written(data), [0.87096, 1.0001, 1.0001, 2.001, 3]);
  });

  it('reads every way to write a DECIMAL type with its precision', function() {
    assert.deepStrictEqual(written({bracketed: 2.675, dec: 2.675, withNull: 2.675, whole: 2.5}), [2.68, 2.68, 2.68, 3]);
    assert.deepStrictEqual(written({spaced: 2.675, wholeNumeric: 2.5}), [2.68, 3]);
  });

  it('does not round when the declaration does not state the scale of the real column', function() {
    // The real column may be decimal(16,2): a guessed scale of 0 would store 12.34 as 12.
    assert.deepStrictEqual(written({bare: 12.34, scaleOnly: 12.34, conflicting: 12.345, threeArgs: 12.3456}),
      [12.34, 12.34, 12.345, 12.3456]);
  });

  it('does not round when the parentheses of the type cannot be read, whatever dataPrecision and dataScale say', function() {
    assert.deepStrictEqual(written({badArgs: 12.34, emptyArgs: 12.34, unclosed: 12.34, badInt: 114.6}),
      [12.34, 12.34, 12.34, 114.6]);
  });

  it('rounds a fraction written to an INT column half away from zero instead of letting SQL Server truncate it', function() {
    assert.deepStrictEqual(written({count: 114.6, big: -114.5, tiny: 114.99999999999999}), [115, -115, 115]);
    assert.deepStrictEqual(written({count: 114.4, big: 2.5}), [114, 3]);
  });

  it('rounds values that JavaScript writes in exponent form', function() {
    // 1e-7 and 1.2345e-3 print in exponent form; 1e21 has no digit past the scale.
    assert.deepStrictEqual(written({amount: 1e-7, rate: 0.0012345, money: 0.00005, scaled: 1e21}), [0, 0.00123, 0.0001, 1e21]);
    assert.deepStrictEqual(written({amount: -0.004, rate: -0.000005}), [0, -0.00001]);
  });

  it('keeps a value that already fits the scale', function() {
    assert.deepStrictEqual(written({amount: 131072.01, rate: 0.87531, money: 12.3456}), [131072.01, 0.87531, 12.3456]);
  });

  it('leaves columns with no `mssql` type, FLOAT, REAL, whole numbers and non-numbers alone', function() {
    // A type given only outside `mssql` may not be the real column, so it is not trusted.
    assert.deepStrictEqual(written({plain: 1.005, ratio: 1.005, real: 1.005, topLevelInt: 1.5, amount: 42}),
      [1.005, 1.005, 1.005, 1.5, 42]);
    assert.deepStrictEqual(written({amount: null}), [null]);
  });

  it('rounds the values of an INSERT, an UPDATE and a REPLACE', function() {
    assert.ok(connector.buildInsert('Price', {amount: 1.005}).params.includes(1.01));
    assert.deepStrictEqual(connector.buildReplace('Price', {id: 1}, {amount: 2.675}).params.slice(0, 1), [2.68]);
  });

  it('does not round a value in a WHERE filter: it would move the boundary of a range', function() {
    const update = connector.buildUpdate('Price', {amount: {lt: 100.004}}, {amount: 2.675});
    assert.deepStrictEqual(update.params, [2.68, 100.004]);
  });

  it('refuses a NaN written to a Number property before anything is sent: the driver would store NULL', async function() {
    for (const statement of [connector.buildInsert('Price', {amount: NaN}),
      connector.buildUpdate('Price', {id: 1}, {count: NaN})]) {
      const err = await new Promise((resolve) => connector.executeSQL(statement.sql, statement.params, {}, resolve));
      assert.match(err.message, /parameter 1 is NaN, which is not a number SQL Server can store/);
    }
  });

  it('keeps a NaN in a WHERE filter as it was: bound as NULL, it matches no row', function() {
    const update = connector.buildUpdate('Price', {amount: NaN}, {amount: 1});
    assert.deepStrictEqual(update.params, [1, NaN]);
  });

  it('does not change the caller\'s object', function() {
    const data = {amount: 1.005};
    written(data);
    assert.deepStrictEqual(data, {amount: 1.005});
  });
});

describe('values compared with a REAL column stay REAL', function() {
  const where = (filter) => {
    const {sql, params} = connector.buildWhere('Price', filter);
    return {sql, params};
  };

  it('casts a fraction in an equality, IN, BETWEEN and range filter, so a stored 0.1 still matches 0.1', function() {
    assert.deepStrictEqual(where({real: 0.1}), {sql: 'WHERE [real]= CAST(? AS REAL)', params: [0.1]});
    assert.deepStrictEqual(where({real: {inq: [0.1, 0.2]}}),
      {sql: 'WHERE [real] IN (CAST(? AS REAL),CAST(? AS REAL))', params: [0.1, 0.2]});
    assert.deepStrictEqual(where({real: {between: [0.1, 0.5]}}),
      {sql: 'WHERE [real] BETWEEN CAST(? AS REAL) AND CAST(? AS REAL)', params: [0.1, 0.5]});
    assert.deepStrictEqual(where({float24: {gt: 0.1}}), {sql: 'WHERE [float24]>CAST(? AS REAL)', params: [0.1]});
  });

  it('casts the value of a REAL column on write too, which stores the same REAL as before', function() {
    const insert = connector.buildInsert('Price', {real: 0.1});
    assert.match(insert.sql, /VALUES\(CAST\(@param1 AS REAL\)\)/);
    assert.deepStrictEqual(insert.params, [0.1]);
  });

  it('reads a bare FLOAT with a length of 24 or less as REAL, as the column is created', function() {
    assert.deepStrictEqual(where({floatLength24: 0.1}), {sql: 'WHERE [floatLength24]= CAST(? AS REAL)', params: [0.1]});
    assert.deepStrictEqual(where({floatPropLength24: 0.1}),
      {sql: 'WHERE [floatPropLength24]= CAST(? AS REAL)', params: [0.1]});
    assert.deepStrictEqual(where({floatLength53: 0.1}), {sql: 'WHERE [floatLength53]=?', params: [0.1]});
    // Unreadable parentheses: the length of the property does not make it REAL.
    assert.deepStrictEqual(where({badFloat: 0.1}), {sql: 'WHERE [badFloat]=?', params: [0.1]});
  });

  it('binds the value itself in LIKE and NOT LIKE, which compare text', function() {
    assert.deepStrictEqual(where({real: {like: 0.5}}), {sql: "WHERE [real] LIKE ? ESCAPE '\\'", params: [0.5]});
    assert.deepStrictEqual(where({real: {nlike: 0.5}}), {sql: "WHERE [real] NOT LIKE ? ESCAPE '\\'", params: [0.5]});
  });

  it('leaves whole numbers, nulls and non-REAL columns as plain parameters', function() {
    assert.deepStrictEqual(where({real: 2}), {sql: 'WHERE [real]=?', params: [2]});
    assert.deepStrictEqual(where({real: null}), {sql: 'WHERE [real] IS NULL', params: []});
    assert.deepStrictEqual(where({float53: 0.1}), {sql: 'WHERE [float53]=?', params: [0.1]});
    assert.deepStrictEqual(where({ratio: 0.1}), {sql: 'WHERE [ratio]=?', params: [0.1]});
    assert.deepStrictEqual(where({amount: 0.1}), {sql: 'WHERE [amount]=?', params: [0.1]});
  });
});
