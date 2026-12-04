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
  scaled: {type: Number, mssql: {dataScale: 3}},
  whole: {type: Number, mssql: {dataType: 'decimal(10,0)'}},
  plain: {type: Number},
  ratio: {type: Number, mssql: {dataType: 'float'}},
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

  it('reads the scale from NUMERIC, MONEY, SMALLMONEY, dataScale and a scale of 0', function() {
    assert.deepStrictEqual(written({rate: 0.8709552238805971, money: 1.00005, scaled: 2.0005, whole: 2.5}),
      [0.87096, 1.0001, 2.001, 3]);
  });

  it('keeps a value that already fits the scale', function() {
    assert.deepStrictEqual(written({amount: 131072.01, rate: 0.87531, money: 12.3456}), [131072.01, 0.87531, 12.3456]);
  });

  it('leaves columns with no declared scale, whole numbers and non-numbers alone', function() {
    assert.deepStrictEqual(written({plain: 1.005, ratio: 1.005, amount: 42}), [1.005, 1.005, 42]);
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

  it('does not change the caller\'s object', function() {
    const data = {amount: 1.005};
    written(data);
    assert.deepStrictEqual(data, {amount: 1.005});
  });
});
